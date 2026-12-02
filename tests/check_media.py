"""Run with the installed OCR Python. Only generated fixtures enter the temporary Vault."""
import base64
import io
import json
import os
import queue
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

with tempfile.TemporaryDirectory(prefix="cloakroom-media-") as directory:
    os.environ["CLOAKROOM_HOME"] = directory
    os.environ["CLOAKROOM_MODE"] = "rules"
    os.environ["CLOAKROOM_VAULT_KEY"] = base64.b64encode(os.urandom(32)).decode()
    from PIL import Image, ImageDraw, ImageFont
    from pypdf import PdfWriter
    from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject

    email = "media-fixture@quillmere.net"
    text = "Contact " + email
    path = Path(directory) / "中文 attachment.txt"
    path.write_text(text, encoding="utf-8-sig")
    image = Image.new("RGB", (1100, 160), "white")
    font = ImageFont.truetype("C:/Windows/Fonts/arial.ttf", 42)
    ImageDraw.Draw(image).text((25, 45), text, fill="black", font=font)
    png = io.BytesIO()
    image.save(png, format="PNG")
    writer = PdfWriter()
    page = writer.add_blank_page(width=600, height=200)
    font_object = DictionaryObject({NameObject("/Type"): NameObject("/Font"),
                                   NameObject("/Subtype"): NameObject("/Type1"),
                                   NameObject("/BaseFont"): NameObject("/Helvetica")})
    page[NameObject("/Resources")] = DictionaryObject({NameObject("/Font"): DictionaryObject({
        NameObject("/F1"): writer._add_object(font_object)})})
    stream = DecodedStreamObject()
    stream.set_data(f"BT /F1 16 Tf 20 120 Td ({text}) Tj ET".encode())
    page[NameObject("/Contents")] = writer._add_object(stream)
    pdf = io.BytesIO()
    writer.write(pdf)
    fixtures = {
        "text_file": {"type": "localFile", "path": str(path)},
        "pdf": {"type": "file", "data": base64.b64encode(pdf.getvalue()).decode()},
        "original_image": {"type": "image", "data": base64.b64encode(png.getvalue()).decode()},
    }
    environment = {**os.environ, "PYTHONPATH": str(Path(__file__).resolve().parents[1] / "cloakroom" / "src")}
    worker = subprocess.Popen([sys.executable, "-u", "-m", "cloakroom.bridge"],
                              stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                              text=True, encoding="utf-8", env=environment)
    replies = queue.Queue()
    def read_replies():
        for line in worker.stdout:
            replies.put(line)

    threading.Thread(target=read_replies, daemon=True).start()

    def call(method, **params):
        worker.stdin.write(json.dumps({"id": 1, "method": method, **params}) + "\n")
        worker.stdin.flush()
        reply = json.loads(replies.get(timeout=35))
        assert "result" in reply, "worker failed"
        return reply["result"]

    try:
        deadline = time.monotonic() + 30
        while call("status")["ocr"] != "ready":
            assert time.monotonic() < deadline, "OCR warmup did not finish"
            time.sleep(0.1)
        results = {}
        for kind, part in fixtures.items():
            started = time.perf_counter()
            result = call("mask", messages=[{"role": "user", "content": [part]}], session="media-" + kind)
            elapsed = round((time.perf_counter() - started) * 1000)
            assert not result["degraded"], kind
            if kind == "original_image":
                assert result["messages"][0]["content"] == [part]
            else:
                wire = json.dumps(result)
                assert email not in wire and "PII_EMAIL_" in wire, kind
            assert elapsed < 3500, (kind, "exceeded renderer deadline", elapsed)
            results[kind] = {"passed": True, "elapsed_ms": elapsed}
        print(json.dumps({"ocr_prewarmed": True, **results}))
    finally:
        worker.kill()
        worker.wait(timeout=5)
