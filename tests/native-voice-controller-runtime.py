"""Compile the real controller/feedback against isolated Android/transport doubles.

Requires QG_KOTLIN_TEST_CLASSPATH containing Kotlin compiler 2.4.10,
stdlib, annotations and kotlinx-coroutines-core-jvm. This never contacts a
backend, creates an order, plays real audio, or certifies a physical device.
"""
import os
from pathlib import Path
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
classpath = os.environ.get("QG_KOTLIN_TEST_CLASSPATH")
if not classpath:
    raise SystemExit("Set QG_KOTLIN_TEST_CLASSPATH to the installed Kotlin compiler/runtime JARs")
shared = ROOT / "native-android/shared/src/main/java/com/queuego/shared"
fixtures = ROOT / "tests/fixtures/native-voice-controller"
with tempfile.TemporaryDirectory(prefix="queuego-voice-") as tmp:
    classes = Path(tmp) / "classes"
    subprocess.run([
        "java", "-cp", classpath, "org.jetbrains.kotlin.cli.jvm.K2JVMCompiler",
        "-no-stdlib", "-no-reflect", "-classpath", classpath,
        "-d", str(classes),
        *map(str, sorted(fixtures.glob("*.kt"))),
        str(shared / "NativeVoiceCallController.kt"),
        str(shared / "NativeVoiceCallFeedback.kt"),
    ], check=True)
    subprocess.run(["java", "-cp", str(classes) + os.pathsep + classpath,
                    "com.queuego.shared.TestKt"], check=True)
