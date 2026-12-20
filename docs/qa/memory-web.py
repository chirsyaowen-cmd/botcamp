"""Evidence-backed memory, two independent mobile Chromium contexts.

From a built checkout run python3 docs/qa/memory-web.py [--postgres]. Same
temporary loopback storage and MOBILE_QA_IMAGES as mobile-personal-agent.py.
These are synthetic records, including a replay of a local Qwen omission.
No provider SDK, live model, paired device, or external service is used.
"""
from contextlib import contextmanager
from importlib import import_module
import json
from pathlib import Path
import tempfile
from urllib.parse import unquote

from playwright.sync_api import expect
from postgres_web import test_storage

phone = import_module("mobile-personal-agent")
button, click, capture, watch = phone.button, phone.click, phone.capture, phone.watch
PARTNER = "杭州周六上午找网球搭子，4.0级，只打单打"
TRADE = ("帮我记下这笔采购：我要买500个保温杯，必须定制包装。每个通常不超过20元人民币，"
         "10天以内交货可以接受每个23元，最晚30天交货。是同一笔订单。")
OMISSION = '{"items":[{"kind":"need","text":"采购500个保温杯，定制包装，10天以内交货，单价不超过23元人民币。","basis":"explicit"}]}'
CIRCLE = "保温杯采购圈"
EXPERIENCE = "我曾负责数据库性能优化。查询时间缩短一半。"
CONTACT = "contact-memory@example.invalid"
UNSELECTED = "想学习陶艺，近两周有空"
INTERNAL = "内部报价18765元"
BRANCH = "已放弃的分支"
ASSISTANT = "机器编写的履历"
BLOCKED = (CONTACT, UNSELECTED, "18765", BRANCH, ASSISTANT, "隐藏消息", "系统标记", "想在宁波学冲浪")


def memory(page, text):
    return page.get_by_test_id("personal-memory").filter(has_text=text)


def wire_text(request):
    return unquote(request.url + (request.post_data_buffer or b"").decode("utf-8", errors="replace"))


@contextmanager
def local_preview(page, *local_text):
    """No writes or selected notes in HTTP requests until explicit save."""
    leaks = []

    def check(request):
        if any(t in wire_text(request) for t in local_text):
            leaks.append("Preview content sent before confirmation")
        if request.url.endswith("/v1/platform/personal-agent") and request.post_data_json["kind"] != "list":
            leaks.append("Personal archive written before confirmation")

    page.on("request", check)
    try:
        yield
        assert not leaks, leaks
    finally:
        page.remove_listener("request", check)


def create_circle(page):
    click(page, "创建圈子")
    dialog = page.get_by_role("dialog")
    dialog.get_by_label("圈子名称").fill(CIRCLE)
    dialog.get_by_label("行业与主题标签").fill("外贸、保温杯")
    click(dialog, "商业供需", "确认创建")
    expect(page.get_by_role("heading", name=CIRCLE)).to_be_visible()
    circle_id = page.get_by_label("切换圈子", exact=True).input_value()
    assert circle_id
    click(page, "返回圈子列表", "返回")
    return circle_id


def switch(page, circle_id):
    scope = page.get_by_test_id("opportunity-circle-select")
    scope.select_option(value=circle_id)
    expect(scope).to_have_value(circle_id)
    phone.refresh(page)
    expect(scope).to_have_value(circle_id)


def rank(page):
    with watch(page, "botrank", "list") as response:
        click(page, "刷新智能匹配")
    assert response.value.ok
    expect(button(page, "刷新智能匹配")).to_be_enabled()
    return response.value.json()


def publish(page, alias, intro, record=None):
    with watch(page, "botrank", "preview") as preview:
        click(page, "整理匹配条件")
    assert preview.value.ok
    ref = dict(id=record["id"], version=record["version"]) if record is not None else None
    assert preview.value.request.post_data_json.get("personalRef") == ref
    draft = page.get_by_test_id("rank-preview")
    expect(draft).to_be_visible()
    expect(draft.locator("input[type=checkbox]:checked")).to_have_count(0)
    draft.get_by_label("展示昵称").fill(alias)
    draft.get_by_label("公开简介").fill(intro)
    with watch(page, "botrank", "publish") as deployed:
        click(draft, "确认发布并匹配")
    assert deployed.value.ok and len(deployed.value.json()["intents"]) == 1
    expect(page.get_by_test_id("rank-active")).to_contain_text(intro)


def row_confirm(page, row, action, confirm):
    dialog = page.get_by_role("dialog")
    click(row, action)
    click(dialog, confirm)
    expect(dialog).not_to_be_visible()


def grant(page, item, allow):
    action, confirm = ("允许匹配", "确认允许匹配") if allow else ("撤回授权", "确认撤回")
    with watch(page, "personal-agent", "replace") as reply:
        row_confirm(page, memory(page, item["text"]), action, confirm)
    assert reply.value.ok
    updated = next(i for i in reply.value.json()["items"] if i["id"] == item["id"])
    assert updated["version"] > item["version"]
    assert updated["scope"] == ("matching" if allow else "private")
    assert updated["text"] == item["text"]
    return updated


def bilateral(host, guest, item):
    assert not phone.list_memories(guest)
    click(guest, "合作机会")
    guest.get_by_test_id("open-botrank").click()
    guest.get_by_label("匹配需求", exact=True).fill(PARTNER)
    publish(guest, "周末运动", "周六单打约球")
    assert not rank(guest)["cards"]
    approved = grant(host, item, True)
    raw = export_one(host, approved)
    assert not rank(guest)["cards"]
    click(memory(host, item["text"]), "去匹配")
    expect(host.get_by_label("匹配需求", exact=True)).to_have_value(item["text"])
    publish(host, "杭城球友", "网球练习", approved)
    view = rank(guest)
    assert len(view["cards"]) == 1
    assert all(value not in str(view) for value in (item["id"], item["text"], EXPERIENCE, "phone_creator"))
    card = guest.get_by_test_id("rank-candidate")
    expect(card).to_have_attribute("data-state", "SATISFIED")
    expect(card).to_contain_text("网球练习")
    card.scroll_into_view_if_needed()
    capture(guest, "guest-match")
    click(host, "AI 档案")
    withdrawn = grant(host, approved, False)
    expect(button(memory(host, item["text"]), "去匹配")).not_to_be_visible()
    assert not rank(guest)["cards"]
    expect(card).to_have_count(0)
    phone.confirm(guest, "撤回分享", "确认撤回")
    click(guest, "合作机会")
    print("PASS two accounts, grant alone invisible, confirmed match, no private notes, both sides withdrawn")
    return withdrawn, approved, raw


def save(page, text, origin, circle_id=None):
    with watch(page, "personal-agent", "save") as response:
        click(page, "保存到私有档案")
    assert response.value.ok and "no-store" in response.value.headers["cache-control"]
    req, data = response.value.request.post_data_json, response.value.json()
    assert req.get("circleId") == data.get("circleId") == circle_id
    assert req["confirmed"] and len(req["items"]) == 1
    entry = req["items"][0]
    assert entry["scope"] == "private" and entry["text"] == text
    assert entry["capture"]["origin"] == origin and entry["capture"]["reviewed"]
    assert not {"original", "evidence", "id", "version", "history"}.intersection(entry)
    row = next(r for r in data["items"] if r["text"] == text)
    assert row.get("circleId") == circle_id and row["scope"] == "private"
    assert row["evidence"]["origin"] == origin and not row["evidence"]["verified"]
    assert row["history"][0]["event"] == "created"
    expect(memory(page, text)).to_be_visible()
    expect(button(memory(page, text), "去匹配")).not_to_be_visible()
    return row


def direct(page):
    assert not phone.list_memories(page)
    with local_preview(page, "想在宁波学冲浪", ASSISTANT):
        choose(page, "conversation.txt", b"\xff\xfe", "text/plain")
        expect(page.get_by_role("alert")).to_contain_text("UTF-8")
        transcript = "用户：想在宁波学冲浪\n豆包：" + ASSISTANT
        choose(page, "conversation.txt", transcript.encode(), "text/plain")
        expect(page.get_by_label("第 1 条内容")).to_have_value("想在宁波学冲浪")
        expect(page.get_by_label("保存第 2 条")).to_have_count(0)
        click(page, "返回原文")
        expect(page.get_by_label("AI 摘要", exact=True)).to_have_value("")
    print("PASS invalid UTF-8 rejected, labelled TXT preview and discard")
    with local_preview(page, phone.GOAL):
        click(page, "直接用原话")
        page.get_by_label("本人原话", exact=True).fill(phone.GOAL)
        capture(page, "direct")
        click(page, "在本机整理")
        expect(page.get_by_label("第 1 条内容")).to_have_value(phone.GOAL)
        select = page.get_by_label("保存第 1 条")
        expect(select).not_to_be_checked()
        expect(button(page, "保存到私有档案")).to_be_disabled()
        select.check()
    row = save(page, phone.GOAL, "original")
    assert row["basis"] == "explicit" and row["kind"] == "need"
    assert row["evidence"]["spans"]
    print("PASS direct statement preview, explicit selection, evidence and private storage")
    return row


def conversations():
    # A branching ChatGPT-style export. The edited-away sibling, assistant,
    # system, hidden user and duplicate messages must not enter the candidate set.
    nodes = {}
    last = None

    def node(role, text, hidden=False):
        nonlocal last
        key = str(len(nodes) + 1)
        message = {"author": {"role": role}, "create_time": 1735689600,
                   "content": {"content_type": "text", "parts": [text]},
                   "metadata": {"is_visually_hidden_from_conversation": hidden}}
        nodes[key] = {"parent": last, "message": message}
        last = key

    node("system", "系统标记")
    node("user", BRANCH)
    last = "1"
    node("user", UNSELECTED)
    node("assistant", ASSISTANT)
    node("user", "隐藏消息", hidden=True)
    node("user", UNSELECTED)
    for interest in ("素描", "摄影", "园艺", "书法", "壁球", "合唱", "绘画", "排球", "木工"):
        node("user", "我喜欢" + interest)
    node("user", EXPERIENCE + CONTACT + "。" + INTERNAL + "。")
    return json.dumps([{"current_node": last, "mapping": nodes}], ensure_ascii=False).encode()


def choose(page, name, buffer, mime="application/json"):
    with page.expect_file_chooser() as chooser:
        click(page, "选择对话文件")
    chooser.value.set_files(dict(name=name, mimeType=mime, buffer=buffer))


def chat_file(page):
    click(page, "导入摘要")
    with local_preview(page, "conversations.json", EXPERIENCE, "陶艺"):
        choose(page, "conversations.json", conversations())
        query = page.get_by_label("筛选导入内容")
        expect(query).to_be_visible()
        expect(page.get_by_label("第 1 条内容")).to_have_value(UNSELECTED)
        expect(page.get_by_label("保存第 1 条")).not_to_be_checked()
        click(page, "下一页")
        text = page.get_by_label("第 11 条内容").input_value()
        assert text.startswith(EXPERIENCE) and text.count("已隐藏") == 2
        assert all(t not in text for t in BLOCKED)
        expect(page.get_by_label("保存第 12 条")).to_have_count(0)
        expect(button(page, "下一页")).to_be_disabled()
        click(page, "上一页")
        query.fill("数据库")
        expect(page.get_by_label("第 11 条内容")).to_have_value(text)
        capture(page, "chat-redaction")
        page.get_by_label("保存第 11 条").check()
        query.fill("陶艺")
        expect(page.get_by_label("保存第 1 条")).not_to_be_checked()
        expect(page.get_by_label("保存第 11 条")).to_have_count(0)
        click(page, "只看已勾选")
        expect(page.get_by_label("保存第 11 条")).to_be_checked()
    row = save(page, text, "chat")
    assert row["basis"] == "inferred" and row["kind"] == "ability"
    ev = row["evidence"]
    assert ev["redactions"] == 2 and ev["observedAt"] == 1735689600000 and ev["locator"].startswith("c1:m")
    expect(page.get_by_test_id("personal-memory")).to_have_count(2)
    print("PASS file picker, active branch, role and duplicate filtering, pagination, two redactions, one saved")
    return row


def correct(page, circle_id):
    assert not phone.list_memories(page)
    with local_preview(page, "保温杯", TRADE, OMISSION):
        page.get_by_label("来源助手").select_option("千问")
        page.get_by_label("AI 摘要", exact=True).fill('{"items":[]}')
        click(page, "核对原话")
        page.get_by_label("对照原话", exact=True).fill(TRADE)
        click(page, "在本机整理")
        expect(page.get_by_label("第 1 条内容")).to_have_value(TRADE)
        expect(page.get_by_label("保存第 1 条")).not_to_be_checked()
        expect(button(page, "保存到私有档案")).to_be_disabled()
        expect(page.get_by_text("摘要可能遗漏", exact=False)).to_be_visible()
        click(page, "返回原文")
        click(page, "取消核对")
        page.get_by_label("AI 摘要", exact=True).fill(OMISSION)
        click(page, "核对原话")
        page.get_by_label("对照原话", exact=True).fill(TRADE)
        click(page, "在本机整理")
        select = page.get_by_label("保存第 1 条")
        text = page.get_by_label("第 1 条内容")
        expect(text).to_have_value(json.loads(OMISSION)["items"][0]["text"])
        expect(select).to_be_disabled()
        expect(button(page, "保存到私有档案")).to_be_disabled()
        expect(page.get_by_text("请先修正", exact=True)).to_be_visible()
        capture(page, "omission")
        alert = page.get_by_role("alert")
        expect(alert).to_contain_text("例外")
        alert.evaluate("el => el.scrollIntoView({block:'center'})")
        capture(page, "omission-detail")
        click(page, "使用原话")
        expect(text).to_have_value(TRADE)
        select.check()
        text.fill(TRADE.replace("必须定制", "禁止定制"))
        expect(select).not_to_be_checked()
        expect(select).to_be_disabled()
        expect(button(page, "保存到私有档案")).to_be_disabled()
        expect(alert).to_contain_text("否定")
        alert.evaluate("el => el.scrollIntoView({block:'center'})")
        capture(page, "contradiction")
        click(page, "使用原话")
        expect(text).to_have_value(TRADE)
        select.check()
    row = save(page, TRADE, "summary", circle_id)
    assert row["source"] == "千问" and row["evidence"]["spans"]
    assert row["evidence"]["comparison"] == "exact"
    for span in row["evidence"]["spans"]:
        assert TRADE[span["start"]:span["end"]] == span["quote"]
    print("PASS Qwen omission replay, changed requirement blocked, selection reset and original restored")
    return row


def export_one(page, row):
    click(page, "导出档案")
    dialog = page.get_by_role("dialog")
    expect(button(dialog, "下载所选档案")).to_be_disabled()
    expect(dialog.get_by_role("checkbox", checked=True)).to_have_count(0)
    dialog.locator("label").filter(has_text=row["text"]).get_by_role("checkbox").check()
    capture(page, "export-proof" if row["evidence"]["verified"] else "export")
    with page.expect_download() as download:
        click(dialog, "下载所选档案")
    raw = download.value.path().read_bytes()
    payload = json.loads(raw)
    assert set(payload) == {"version", "format", "exportedAt", "items"}
    assert payload["format"] == "botcamp.memory" and payload["version"] == 1
    assert payload["items"] == [{key: row[key] for key in ("text", "kind", "expiresAt", "days")}]
    return raw


def transfer(page, raw, original):
    prior = phone.list_memories(page)
    assert all(r["text"] != original["text"] for r in prior)
    if prior:
        click(page, "导入摘要")
    with local_preview(page, original["text"]):
        choose(page, "portable.json", raw)
        expect(page.get_by_label("第 1 条内容")).to_have_value(original["text"])
        expect(page.get_by_label("保存第 1 条")).not_to_be_checked()
        page.get_by_label("保存第 1 条").check()
    copy = save(page, original["text"], "transfer")
    assert copy["id"] != original["id"] and copy["basis"] == "inferred"
    assert copy["source"] == "档案迁移" and copy["expiresAt"] <= original["expiresAt"]
    assert len(copy["history"]) == 1
    expect(memory(page, copy["text"])).to_contain_text("未经平台核验")
    capture(page, "reimport-proof" if original["evidence"]["verified"] else "reimport")
    click(page, "合作机会")
    restored = phone.list_memories(page)
    assert copy in restored and [r for r in restored if r["id"] != copy["id"]] == prior
    click(page, "合作机会")
    print("PASS selected export, no identity, proof, TTL extension or authorization inherited")


def revision(page, old):
    click(memory(page, old["text"]), "编辑")
    dialog = page.get_by_role("dialog")
    dialog.get_by_label("有效天数").fill("7")
    with watch(page, "personal-agent", "replace") as response:
        click(dialog, "保存修改")
    assert response.value.ok
    row = next(i for i in response.value.json()["items"] if i["id"] == old["id"])
    assert row["days"] == 7 and row["scope"] == "private" and row["version"] > old["version"]
    history = sorted(row["history"], key=lambda r: r["version"])
    assert [r["event"] for r in history] == ["created", "granted", "revoked", "edited"]
    assert [r["version"] for r in history] == [1, 2, 3, 4]
    card = memory(page, row["text"])
    card.get_by_text("查看来源与修订", exact=True).click()
    expect(card.locator("details")).to_contain_text("第 4 版 · 修订")
    card.scroll_into_view_if_needed()
    capture(page, "revisions")
    print("PASS edit, grant, revoke and creation history with monotonic versions")
    return row


def circles(page, outside):
    click(page, "合作机会")
    cid = create_circle(page)
    switch(page, cid)
    trade = correct(page, cid)
    expect(page.get_by_test_id("personal-memory")).to_have_count(1)
    expect(page.get_by_test_id("personal-agent")).to_contain_text(CIRCLE)
    capture(page, "circle-private")
    click(page, "合作机会")
    switch(page, "")
    assert {r["id"] for r in phone.list_memories(page)} == outside
    expect(memory(page, TRADE)).to_have_count(0)
    click(page, "合作机会")
    switch(page, cid)
    assert phone.list_memories(page) == [trade]
    with watch(page, "personal-agent", "clear") as response:
        phone.confirm(page, "清空档案", "确认清空")
    assert response.value.ok and response.value.request.post_data_json["circleId"] == cid
    assert response.value.json()["items"] == []
    click(page, "合作机会")
    assert not phone.list_memories(page)
    click(page, "合作机会")
    switch(page, "")
    assert {r["id"] for r in phone.list_memories(page)} == outside
    click(page, "合作机会")
    print("PASS scope switches, corrected trade stayed in its circle and clear did not alter outside records")


def delivered(host, guest, outside):
    phone.projects(host, guest)
    click(host, "合作机会")
    assert {r["id"] for r in phone.list_memories(host)} == outside
    with watch(host, "personal-agent", "suggestions") as response:
        click(host, "查看建议")
    assert response.value.ok
    data = response.value.json()
    assert {r["id"] for r in data["items"]} == outside
    assert len(data["suggestions"]) == 1
    suggestion = data["suggestions"][0]
    assert suggestion["origin"] == "outcome"
    assert all(t not in str(data) for t in (phone.REVIEW, phone.HOST_DRAFT, phone.GUEST_DRAFT, phone.PLAN))
    card = host.get_by_test_id("memory-suggestion")
    expect(card).to_contain_text("我参与")
    capture(host, "project-suggestion")
    with watch(host, "personal-agent", "adopt") as adopted:
        click(card, "采纳为私有档案")
    assert adopted.value.ok
    assert adopted.value.request.post_data_json == {
        "kind": "adopt", "suggestionId": suggestion["id"], "confirmed": True,
    }
    row, = [i for i in adopted.value.json()["items"] if i["id"] not in outside]
    assert row["scope"] == "private" and row["text"] == suggestion["item"]["text"]
    assert row["evidence"]["origin"] == "outcome" and row["evidence"]["verified"]
    assert row["history"][0]["event"] == "adopted"
    saved = memory(host, row["text"])
    expect(saved).to_contain_text("平台记录可核验")
    expect(button(saved, "允许匹配")).to_have_count(0)
    saved.scroll_into_view_if_needed()
    capture(host, "project-private")
    raw = export_one(host, row)
    click(host, "合作机会")
    click(guest, "合作机会")
    assert all(r["text"] != row["text"] for r in phone.list_memories(guest))
    click(guest, "合作机会")
    print("PASS joint project delivery, no automatic memory, explicit private adoption and no peer write")
    transfer(guest, raw, row)
    print("PASS verified participation loses platform verification on import")


def large_archive(page):
    initial = phone.list_memories(page)
    click(page, "导入摘要")
    entries = [f"我想参加第 {i} 期摄影练习班" for i in range(1, 31)]
    with local_preview(page, "摄影练习班"):
        chat = {"messages": [{"role": "user", "content": text} for text in entries]}
        choose(page, "activities.json", json.dumps(chat, ensure_ascii=False).encode())
        for i in range(1, 31):
            if i in (11, 21):
                click(page, "下一页")
            page.get_by_label(f"保存第 {i} 条", exact=True).check()
    with watch(page, "personal-agent", "save") as saved:
        click(page, "保存到私有档案")
    assert saved.value.ok
    full = saved.value.json()
    assert len(full["items"]) == len(initial) + 30
    cards = page.get_by_test_id("personal-memory")
    expect(cards).to_have_count(20)
    unseen = full["items"][29]
    expect(memory(page, unseen["text"])).to_have_count(0)
    search = page.get_by_label("搜索档案", exact=True)
    with local_preview(page, unseen["text"]):
        search.fill(unseen["text"])
        expect(cards).to_have_count(1)
        expect(memory(page, unseen["text"])).to_be_visible()
        search.fill("")
        page.get_by_role("button", name="显示更多资料").click()
        expect(cards).to_have_count(len(full["items"]))
    with watch(page, "personal-agent", "list") as refreshed:
        click(page, "刷新档案")
    reply = refreshed.value.json()
    assert refreshed.value.request.post_data_json == {
        "kind": "list", "ifRevision": full["revision"],
        "known": [{"id": row["id"], "version": row["version"]} for row in full["items"]],
    }
    assert reply["items"] == [] and reply["delta"] == {"base": full["revision"]}
    assert reply["revision"] == full["revision"]
    expect(cards).to_have_count(len(full["items"]))
    with watch(page, "personal-agent", "delete") as removed:
        row_confirm(page, memory(page, unseen["text"]), "删除", "确认删除")
    delta = removed.value.json()
    assert delta["items"] == [] and delta["delta"]["base"] == full["revision"]
    assert delta["delta"]["order"] == [
        {"id": item["id"], "version": item["version"]} for item in full["items"] if item["id"] != unseen["id"]
    ]
    search.fill(unseen["text"])
    expect(cards).to_have_count(0)
    search.fill("")
    click(page, "合作机会")
    assert [r["id"] for r in phone.list_memories(page)] == [r["id"] for r in delta["delta"]["order"]]
    print("PASS large archive, local search beyond the first page, incremental refresh, deletion and full reload")


def journey(_origin, host, guest):
    leaks = []

    def guard(request):
        if any(token in wire_text(request) for token in BLOCKED):
            leaks.append("Private file content sent")

    for page in (host, guest):
        page.on("request", guard)
    item = direct(host)
    other = chat_file(host)
    withdrawn, approved, raw = bilateral(host, guest, item)
    transfer(guest, raw, approved)
    # A same-origin popup initially inherits the opener's session. Keep its
    # old export sheet open while the first screen edits the same record.
    with host.expect_popup() as popup:
        host.evaluate("window.open(location.origin, '_blank'); void 0")
    other_screen = popup.value
    other_screen.on("request", guard)
    other_screen.route("**/*", lambda r: r.continue_() if r.request.url.startswith(_origin + "/") else r.abort())
    other_screen.get_by_test_id("open-personal-agent").wait_for()
    phone.list_memories(other_screen)
    click(other_screen, "导出档案")
    dialog = other_screen.get_by_role("dialog")
    dialog.locator("label").filter(has_text=withdrawn["text"]).get_by_role("checkbox").check()
    downloads = []
    other_screen.on("download", lambda file: downloads.append(file))
    latest = revision(host, withdrawn)
    with watch(other_screen, "personal-agent", "list") as refreshed:
        click(dialog, "下载所选档案")
    assert refreshed.value.ok
    expect(dialog).to_contain_text("所选资料已改变或过期")
    assert not downloads
    other_screen.close()
    print("PASS stale export blocked after a concurrent edit in another tab")
    outside = {latest["id"], other["id"]}
    circles(host, outside)
    delivered(host, guest, outside)
    large_archive(host)
    assert not leaks, leaks
    print("PASS no HTTP request contained unselected, masked, assistant or abandoned branch markers")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="memory-web-qa-") as tmp:
        with test_storage(tmp) as storage:
            phone.run(Path(tmp), storage, journey=journey)
