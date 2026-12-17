"""Malformed request bodies must not leak into the next keep-alive request."""
import json
import socket
import threading
from types import SimpleNamespace
import unittest

from catanbot.web.server import Server


class HttpBodyTests(unittest.TestCase):
    def setUp(self):
        demo = SimpleNamespace(call=lambda path, body: {"ok": True})
        self.server = Server(("127.0.0.1", 0), SimpleNamespace(public_demo=True,
                                                            demo=demo, sessions={}))
        self.worker = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.worker.start()
        self.addCleanup(self.stop)

    def stop(self):
        self.server.shutdown()
        self.server.server_close()
        self.worker.join(timeout=2)

    def exchange(self, request):
        with socket.create_connection(self.server.server_address, timeout=2) as connection:
            connection.sendall(request)
            connection.shutdown(socket.SHUT_WR)
            chunks = []
            while True:
                data = connection.recv(65536)
                if not data:
                    return b"".join(chunks)
                chunks.append(data)

    def test_invalid_framing_closes_without_processing_a_followup(self):
        followup = b"GET /api/health HTTP/1.1\r\nHost: localhost\r\n\r\n"
        for framing in (b"Content-Length: -1", b"Content-Length: invalid",
                        b"Content-Length: 1000001", b"Transfer-Encoding: chunked"):
            with self.subTest(framing=framing):
                response = self.exchange(b"POST /api/new HTTP/1.1\r\nHost: localhost\r\n"
                                         b"Content-Type: application/json\r\n" + framing
                                         + b"\r\n\r\n{}" + followup)
                self.assertTrue(response.startswith(b"HTTP/1.1 400"), response)
                self.assertEqual(response.count(b"HTTP/1.1 "), 1)

    def test_incomplete_json_is_rejected_and_valid_json_keeps_working(self):
        incomplete = self.exchange(b"POST /api/new HTTP/1.1\r\nHost: localhost\r\n"
                                   b"Content-Type: application/json\r\nContent-Length: 30\r\n\r\n{}")
        self.assertIn(b"incomplete request body", incomplete)
        body = json.dumps({"training": True}).encode()
        valid = self.exchange(b"POST /api/new HTTP/1.1\r\nHost: localhost\r\n"
                              b"Content-Type: application/json\r\nContent-Length: "
                              + str(len(body)).encode() + b"\r\n\r\n" + body
                              + b"GET /api/health HTTP/1.1\r\nHost: localhost\r\n\r\n")
        self.assertEqual(valid.count(b"HTTP/1.1 200"), 2)


if __name__ == "__main__":
    unittest.main()
