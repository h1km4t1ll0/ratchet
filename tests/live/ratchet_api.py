"""Loopback transport for one disposable live installation."""

import http.client
import json
import os
import secrets


class Client:
    def __init__(self, timeout, cookie=""):
        self.timeout = timeout
        self.cookie = cookie

    def request(self, op, **fields):
        conn = http.client.HTTPConnection("127.0.0.1", int(os.environ["BENCH_PORT"]), timeout=self.timeout)
        try:
            conn.request(
                "POST", "/api", json.dumps(dict(op=op, **fields)),
                {"X-Ratchet": "1", "Content-Type": "application/json", "Cookie": self.cookie},
            )
            response = conn.getresponse()
            self.cookie = response.getheader("set-cookie", self.cookie).split(";")[0]
            result = json.loads(response.read())
        finally:
            conn.close()
        if "error" in result:
            raise RuntimeError(result["error"])
        return result["data"]

    def setup(self):
        if not self.request("me").get("setup"):
            raise ValueError("Expected a new installation")
        self.request("bootstrap", username="root", password=secrets.token_hex(22))
        self.request("config", provider="local", model="Qwen3.5-0.8B", token="", steps="6",
                     tools="read,list,search,write,edit,skill")
