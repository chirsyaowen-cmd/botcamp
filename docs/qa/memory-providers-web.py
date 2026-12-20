"""Test voluntary Claude/Codex import and draft confirmation on two isolated accounts."""
import json,tempfile,datetime
from pathlib import Path
from importlib import import_module
from playwright.sync_api import expect
from postgres_web import test_storage
qa=import_module('memory-sync-web')
m=qa.m
def journey(origin,host,guest):
    for page,app,source,text in ((host,'Claude','claude','我想在杭州找一个网球搭档。'),(guest,'Codex','codex','我想在上海找一位英语翻译。')):
        assert not m.list_memories(page)
        t=datetime.datetime.now(datetime.timezone.utc).isoformat()
        human={'type':'user','message':{'role':'user','content':text},'timestamp':t} if source=='claude' else {'type':'event_msg','payload':{'type':'user_message','message':text},'timestamp':t}
        secret='不可导入的工具输出'
        data='\n'.join([json.dumps(human,ensure_ascii=False),json.dumps({'type':'tool','content':secret},ensure_ascii=False)])
        with qa.local(page,text,secret):
            page.get_by_test_id('memory-file-source').select_option(app)
            page.get_by_test_id('memory-recent').check()
            page.get_by_label("选择对话文件").set_input_files({'name':source+'.jsonl','mimeType':'application/x-ndjson','buffer':data.encode()})
            expect(page.get_by_label('第 1 条内容')).to_have_value(text)
            expect(page.get_by_label('保存第 2 条')).to_have_count(0)
            expect(page.get_by_label('保存第 1 条')).not_to_be_checked()
            m.click(page,'返回原文')
            assert not qa.open_sync(page)['pending']
            sync=qa.sync
            sync(page,'source').select_option(source)
            sync(page,'mode').select_option('scheduled')
            prompt=sync(page,'prompt').input_value()
            assert app in prompt and '09:00 和 21:00' in prompt
            packet=qa.packet(qa.item(text),source=source)
            sync(page,'paste').fill(qa.encode(packet))
            sync(page,'preview').click()
            expect(sync(page,'preview-item')).to_have_count(1)
            sync(page,'preview-item').get_by_role('checkbox').check()
        staged=qa.stage(page,packet)
        assert staged['source']==source
        entry=qa.accept(page,staged)
        assert entry['source']==app and entry['scope']=='private'
        print('PASS',app,'isolated mobile web + selected JSONL + scheduled prompt + manual confirmation')
with tempfile.TemporaryDirectory() as tmp:
    with test_storage(tmp) as storage:
        m.run(Path(tmp),storage,journey=journey)
