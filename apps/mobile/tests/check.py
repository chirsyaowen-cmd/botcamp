#!/usr/bin/env python3
"""Native project wiring, real share serialization and optional Apple SDK tests."""
import argparse
import base64
import json
from pathlib import Path
import os
import plistlib
import shutil
import subprocess
import tempfile
import xml.etree.ElementTree as XML

os.chdir(Path(__file__).resolve().parents[1])
parser = argparse.ArgumentParser()
parser.add_argument("--require-swift", action="store_true")
parser.add_argument("--native-only", action="store_true", help="stand-alone checks outside the BotCamp workspace")
args = parser.parse_args()
if not __debug__:
    raise RuntimeError("Run this suite without Python -O")


def run(*cmd, stdin=None):
    return subprocess.run(cmd, text=True, check=True, input=stdin, stdout=subprocess.PIPE).stdout


def plist(path):
    return plistlib.loads(Path(path).read_bytes())


android = Path("android/app/src/main")
java = android / "java/org/botcamp/share"
manifest = XML.parse(android / "AndroidManifest.xml")
attr = "{http://schemas.android.com/apk/res/android}"
assert not manifest.findall(".//uses-permission")
activity, = manifest.findall(".//activity")
assert activity.attrib[attr+"name"] == ".ShareActivity" and activity.attrib[attr+"exported"] == "true"
assert manifest.find("application").attrib[attr+"allowBackup"] == "false"
assert {e.attrib[attr+"name"] for e in activity.findall(".//action")} == {
    "android.intent.action.MAIN", "android.intent.action.SEND"}
assert [e.attrib for e in activity.findall(".//data")] == [{attr+"mimeType": "text/plain"}]
for path in (android / "res").rglob("*.xml"):
    XML.parse(path)
bridge = (java / "ShareActivity.java").read_text()
for expected in ("Intent.EXTRA_TEXT", "SharePayload.link(base, text)", "FLAG_SECURE", "setSaveEnabled(false)"):
    assert expected in bridge
assert bridge.count("startActivity(") == 1 and bridge.count(".putString(") == 1
assert 'putString("site", base)' in bridge

privacy = plist("ios/App/PrivacyInfo.xcprivacy")
assert privacy["NSPrivacyTracking"] is False
assert privacy["NSPrivacyAccessedAPITypes"][0]["NSPrivacyAccessedAPITypeReasons"] == ["CA92.1"]
base = plist("ios/App/Info.plist")
ext = plist("ios/Share/Info.plist")
ent = plist("ios/Shared/Share.entitlements")
assert [base["BotCampGroup"]] == [ext["BotCampGroup"]] == ent["com.apple.security.application-groups"]
assert ext["NSExtension"]["NSExtensionPointIdentifier"] == "com.apple.share-services"
assert ext["NSExtension"]["NSExtensionAttributes"]["NSExtensionActivationRule"] == {
    "NSExtensionActivationSupportsText": True}
assert "ShareViewController" in ext["NSExtension"]["NSExtensionPrincipalClass"]
if not args.native_only:
    project = json.loads(run("node", "--input-type=module", "-e", """
        import {parse} from "yaml"; import {readFileSync} from "node:fs";
        console.log(JSON.stringify(parse(readFileSync("ios/project.yml", "utf8"))));
    """))
    assert project["targets"]["BotCamp"]["dependencies"] == [{"target": "BotCampCapture", "embed": True}]
    assert project["targets"]["BotCampCapture"]["settings"]["base"]["APPLICATION_EXTENSION_API_ONLY"]
    prompt_resource = {"path": "App/MemorySyncPrompt.txt", "buildPhase": "resources"}
    app_sources = project["targets"]["BotCamp"]["sources"]
    assert app_sources.count(prompt_resource) == 1
    assert "MemorySyncPrompt.txt" in next(x["excludes"] for x in app_sources if x["path"] == "App")
    assert Path("ios", prompt_resource["path"]).is_file()
    for target in project["targets"].values():
        assert Path("ios", target["settings"]["base"]["INFOPLIST_FILE"]).is_file()
        assert "Shared" in [x["path"] for x in target["sources"]]
        assert all(Path("ios", x["path"]).is_dir() for x in target["sources"] if x != prompt_resource)
    assert prompt_resource not in project["targets"]["BotCampCapture"]["sources"]
share = Path("ios/Share/ShareViewController.swift").read_text()
inbox = Path("ios/Shared/Inbox.swift").read_text()
intent = Path("ios/App/CaptureIntent.swift").read_text()
assert "Inbox.save(" in intent and "Inbox.save(" in share and "openURL" not in share
assert ".completeFileProtection" in inbox and "isExcludedFromBackup = true" in inbox and "900.0" in inbox
assert "authenticationPolicy" in intent and "SharePayload.link(" not in intent
assert "MemorySyncIntent()" in intent and "mode.prompt(for: source" in intent
host = Path("ios/App/BotCampApp.swift").read_text()
assert "MemorySyncView()" in host and "UIApplicationDelegateAdaptor(MemoryReminders.self)" in host
sync = Path("ios/App/MemorySyncView.swift").read_text()
assert "ShareLink(item: prompt)" in sync and ".localOnly: true" in sync
assert "UIPasteboard.general.string" not in sync and "openURL" not in sync
print("PASS  Android manifest, resources and iOS target wiring")

target = "https://camp.example.org"
cases = [(target, text, target) for text in [
    "杭州周六上午打网球，我是 3.5 级，只打单打 🎾",
    "  AI resume\n#bc-share=2&a=1?/a%23+\r\n报价 ¥ 23\t",
    "!?&'()*+,/;=@#[]%~ -._:’\\",
    "أحتاج مورّدًا 🫖", "Make\u0301 · Português · 東京",
    "a" * 4000, "🎾" * 2000, "中" * 4000,
    "https://third-party.example/#bc-share=ignore",
]]
cases.extend([
    ("HTTPS://CAMP.Example.ORG:443/", "yes", target),
    (target + ":8443/", "测试", target + ":8443"),
    (target + ":65535", "测试", target + ":65535"),
])
for value in ("", " ", "\ufeff\t\n", "x\x00y", "a" * 4001, "🎾" * 2000 + "!"):
    cases.append((target, value, None))
# Character.isWhitespace, Unicode White_Space and ECMAScript trim disagree on some C0/C1 codes.
# Reject controls before transferring the text, preserving CR, LF and TAB within real content.
for cp in [*range(32), *range(127, 160)]:
    cases.append((target, chr(cp), None))
    cases.append((target, "A" + chr(cp) + "B", target if cp in (9, 10, 13) else None))
for site in ["", "http://camp.example.org", "camp.example.org", "https://localhost", "https://127.0.0.1",
             "https://camp.123", "https://camp..org", "https://xn--example.com", "https://测试.中国",
             "https://-camp.org", "https://camp-.org", "https://camp_fake.org", "https://camp.org.",
             "https://u:p@camp.example.org", " " + target, "https://" + "x" * 64 + ".org"]:
    cases.append((site, "test", None))
for tail in [":0", ":080", ":99999", ":8443:4", ":65536", ":", "/foo", "//", "#abc", "%00", "\n",
             "/?code=123", "?x", "@other.org", "\\other.org", "\x00", ";foo"]:
    cases.append((target + tail, "test", None))

expected = json.loads(run("node", "--input-type=module", "-e", """
    import {readFileSync} from "node:fs";
    const cases = JSON.parse(readFileSync(0,"utf8"));
    console.log(JSON.stringify(cases.map(([, text, origin]) =>
        origin ? origin + "/#bc-share=" + encodeURIComponent(text) : "INVALID")));
""", stdin=json.dumps(cases)))
if not args.native_only:
    run("node", "--input-type=module", "-e", """
        import {readFileSync} from "node:fs";
        import {parseMobileEntry} from "../web/src/client/mobile-entry.ts";
        for (const [url, text] of JSON.parse(readFileSync(0, "utf8"))) {
            const target = new URL(url);
            const result = parseMobileEntry(target.hash);
            if (target.search || result?.kind !== "share" || result.text !== text)
                throw Error("Share fragment did not round-trip");
        }
    """, stdin=json.dumps([(url, case[1]) for case, url in zip(cases, expected) if url != "INVALID"]))
    run("node", "--input-type=module", "-e", """
        import {parseMobileEntry} from "../web/src/client/mobile-entry.ts";
        for (let cp=0; cp<=159; cp++) {
            if ((cp>=32 && cp<127) || [9,10,13].includes(cp)) continue;
            if (parseMobileEntry("#bc-share=A"+encodeURIComponent(String.fromCodePoint(cp))+"B")?.kind !== "invalid")
                throw Error("Unexpected control character accepted");
        }
    """)
    print("PASS  PWA parser round trips valid fragments and rejects invalid control characters")


def encode(s):
    return base64.b64encode(s.encode()).decode()


sample = "".join(encode(site) + ":" + encode(text) + "\n" for site, text, _ in cases)


def check(label, result):
    got = result.splitlines()
    assert len(got) == len(expected), label
    for idx, (actual, reference) in enumerate(zip(got, expected)):
        assert actual == reference, f"{label} mismatch on case {idx}"
    print(f"PASS  {label} · {len(expected)} site, length and Unicode cases")


with tempfile.TemporaryDirectory(prefix=".native-test-", dir=".") as temp:
    run("java", "-m", "jdk.compiler/com.sun.tools.javac.Main", "-d", temp,
        java / "SharePayload.java", "tests/Contract.java")
    check("Android Java payload", run("java", "-cp", temp, "org.botcamp.share.Contract",
                                      java / "ShareActivity.java", stdin=sample))
    if shutil.which("swiftc"):
        executable = str(Path(temp, "test").resolve())
        run("swiftc", "ios/Shared/SharePayload.swift", "tests/main.swift", "-o", executable)
        check("iOS Swift payload", run(executable, stdin=sample))
        run("swiftc", "-frontend", "-parse", *sorted(Path("ios").glob("*/*.swift")))
        emit = str(Path(temp, "emit-prompts").resolve())
        shutil.copy("ios/App/MemorySyncPrompt.txt", temp)
        run("swiftc", "-parse-as-library", "ios/App/MemorySync.swift", "tests/MemorySyncTests.swift", "-o", emit)
        prompts = json.loads(run(emit))
        print("PASS  Swift prompt rendering · 720 local clock pairs, permission, repair and rollback")
        print("PASS  Swift local review · 720 reschedules and refreshes, DST, travel, checkpoints and duplicate packets")
        if not args.native_only:
            # Fill the example fields as a synthetic reply, then use the actual Swift link encoder.
            replies = []
            samples = {"<类型>": "need", "<原句>": "我想找杭州周六的网球搭子。",
                       "<旧原句>": "我想找杭州周五的网球搭子。", "<最新原句>": "网球改到周六上午。",
                       "<撤回原句>": "取消周五网球安排。", "<当前时间>": "2026-05-06T21:00:00+08:00",
                       "<消息时间>": "2026-05-06T18:00:00+08:00", "<旧消息时间>": "2026-05-06T09:00:00+08:00"}
            for prompt in prompts.values():
                for field, example in samples.items():
                    prompt = prompt.replace(field, example)
                replies.extend(line for line in prompt.splitlines() if line.startswith("{"))
            assert len(replies) == 48
            urls = run(executable, stdin="".join(encode(target) + ":" + encode(text) + "\n"
                                                 for text in replies)).splitlines()
            assert len(urls) == len(replies)
            run("node", "--input-type=module", "-e", """
                import {readFileSync} from "node:fs";
                import {registerHooks} from "node:module";
                import {deepStrictEqual} from "node:assert";
                import {parseMobileEntry} from "../web/src/client/mobile-entry.ts";
                registerHooks({resolve(path, context, next) {
                    if(context.parentURL?.includes("/packages/contracts/src/") &&
                       path.startsWith("./") && path.endsWith(".js")) path=path.slice(0,-3)+".ts";
                    return next(path, context);
                }});
                const {memorySyncPrompt, parseMemorySync}=await import("../../packages/contracts/src/memory-sync.ts");
                const {prompts, replies, urls} = JSON.parse(readFileSync(0,"utf8"));
                const {syncSources, syncModes}=await import("../../packages/contracts/src/memory-providers.ts");
                deepStrictEqual([...syncSources].sort(), ["chatgpt", "claude", "codex", "doubao"]);
                deepStrictEqual([...syncModes].sort(), ["halfday", "once", "scheduled"]);
                for (const source of syncSources) for (const mode of syncModes) {
                    if (prompts[source+"."+mode] !== memorySyncPrompt(source, mode))
                        throw Error("Swift prompt differs for "+source+" "+mode);
                }
                replies.forEach((text, i) => {
                    const target = new URL(urls[i]);
                    const entry = parseMobileEntry(target.hash);
                    deepStrictEqual(entry, {kind:"share", text});
                    const expected = JSON.parse(text);
                    delete expected.now;
                    for (const item of expected.items) { delete item.at; delete item.previousAt; }
                    deepStrictEqual(parseMemorySync(entry.text), expected);
                });
            """, stdin=json.dumps(dict(prompts=prompts, replies=replies, urls=urls)))
            print("PASS  iOS and contract prompts agree byte for byte · 4 sources × 3 modes · 48 example round trips")
    elif args.require_swift:
        raise RuntimeError("swiftc is required")
    else:
        print("SKIP  Swift payload requires swiftc")
print("Native SDK builds, signing, App Groups and physical device checks are separate.")
