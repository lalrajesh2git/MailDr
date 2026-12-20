"""Local integration check. Uses two ephemeral localhost servers and temporary data."""
from base64 import b64encode
from datetime import date
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import io
import json
import os
from pathlib import Path
import re
import sys
import tempfile
from threading import Thread
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from docx import Document


class TestModel(BaseHTTPRequestHandler):
    prompts = []

    def do_POST(self):
        prompt = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        self.prompts.append(prompt)
        if prompt['messages'][0]['content'].startswith('Inventory the incoming email'):
            result = {'requests':[]}
        elif prompt['messages'][0]['content'].startswith('Draft one Indian English'):
            sources = re.findall(r'^Evidence (E\d+)',prompt['messages'][-1]['content'],re.M)
            result = dict(status='supported',sources=sources,
                          answer='Drawing B-17, revision R3, specifies Fe 500D reinforcement.')
        elif len(prompt['messages']) == 3:
            result = {'queries':['reinforcement B-17 revision','revised pour sequence approval']}
        else:
            packet = json.loads(prompt['messages'][-1]['content'])['retrieved_sources']
            sources = [s['id'] for s in packet if s['file'].endswith(('.pdf','.xlsx')) and 'B-17' in s['text']]
            assert len(sources) >= 2
            result = {'items':[dict(question='Drawing B-17 grade and current revision',status='supported',sources=sources,
                                    answer='Drawing B-17, revision R3, specifies Fe 500D reinforcement.'),
                               dict(question='Has approval been issued for the revised pour sequence?',
                                    status='missing',sources=[],answer='Unconfirmed.')]}
        payload = json.dumps({'choices':[{'message':{'content':json.dumps(result)}}]}).encode()
        self.send_response(200)
        self.end_headers()
        self.wfile.write(payload)


def start(handler):
    server = ThreadingHTTPServer(('127.0.0.1',0),handler)
    Thread(target=server.serve_forever, daemon=True).start()
    return server


class InMemorySocket:
    def __init__(self, message):
        self.input = io.BytesIO(message)
        self.output = io.BytesIO()

    def makefile(self, *args):
        return self.input

    def sendall(self, data):
        self.output.write(data)


def exchange(handler, path, headers, payload=b'', post=False):
    headers = dict(headers, Host='127.0.0.1', Connection='close', **{'Content-Length':str(len(payload))})
    wire = ('POST' if post else 'GET')+' '+path+' HTTP/1.0\r\n'
    wire += ''.join(k+': '+v+'\r\n' for k,v in headers.items())+'\r\n'
    sock = InMemorySocket(wire.encode()+payload)
    handler(sock,('127.0.0.1',0),None)
    head, body = sock.output.getvalue().split(b'\r\n\r\n',1)
    return int(head.split()[1]),body


class InProcessModelOpener:
    def open(self, request, timeout):
        status, payload = exchange(TestModel,request.selector,dict(request.header_items()),request.data,True)
        assert status==200
        return io.BytesIO(payload)


def run(in_process=False):
    with tempfile.TemporaryDirectory() as folder:
        os.environ.update(MAILAGENT_DATA=folder,MAILAGENT_DATABASE=str(Path(folder)/'test.sqlite3'),
                          MAILAGENT_DOCUMENTS=str(Path(folder)/'documents'),
                          MAILAGENT_ADMIN_PASSWORD='test-passphrase-for-local-test',MAILAGENT_ADMIN_EMAIL='admin@local.test')
        import app
        from engine import agent, answer_request, approval_records, recorded_approval, request_units
        requests = request_units(
            'Please confirm the drift factor and specify the applicable return period.\n'
            'Has approval been issued for the wind study?')
        assert len(requests)==3
        message = ('Please supply the test certificate. It would help us to know the inspection date. '
                   'For release, the delivery team is relying on a signed schedule. '
                   'The documents are due by Friday.')
        with patch('engine.model_request',return_value={'requests':[
            {'quote':'Please supply the test certificate','kind':'action'},
            {'quote':'the delivery team is relying on a signed schedule','kind':'action'},
            {'quote':'Confirm a nonexistent approval','kind':'question'},
        ]}) as planner:
            review = agent({'subject':'Inspection records','latest':message},[],{},[])
        assert planner.call_count==1
        assert len(review)==4 and all(item['status']=='missing' for item in review)
        assert any('inspection date' in item['question'] for item in review)
        assert any('signed schedule' in item['question'] for item in review)
        assert any('Friday' in item['question'] and '[Confirm deadline]' in item['answer'] for item in review)
        assert all('nonexistent' not in item['question'] for item in review)
        with patch('engine.model_request',side_effect=ValueError('invalid model response')):
            incomplete=agent({'subject':'Inspection records','latest':'Please supply the certificate.'},[],{},[])
        assert any('[Check coverage]' in item['answer'] for item in incomplete)
        pending = dict(id='E1',file='Signed consultant comments.pdf',text='The wind study was reviewed. Approval for the wind study is pending.')
        incoming = dict(id='E2',file='Incoming email',text='Approval was granted for the wind study.')
        issued = dict(id='E3',file='Approval record.pdf',text='Approval was granted for the wind study.')
        assert not recorded_approval('Has approval been issued for the wind study?', [pending,incoming])
        assert not recorded_approval('Has approval been issued for the wind study?', [issued])
        question='Has Electrotherm CRS Fe 550D been approved for CEPZ/MUM/15 OF 2025-26?'
        available=dict(id='approval',file_id='approval-file',file='Written approval.pdf',where='Page 1',
                       text='Contract CEPZ/MUM/15 OF 2025-26. Electrotherm CRS Fe 550D was approved. Valid until 31 December 2026.')
        today=date(2026,12,13)
        assert len(approval_records(question,[available],on=today)[0])==1
        for old,new in [('550D','500D'),('MUM/15','MUM/18'),('2025-26','2024-25'),('Electrotherm','OtherMake'),(' CRS ',' TMT ')]:
            different=dict(available,text=available['text'].replace(old,new))
            assert approval_records(question,[different],on=today)==([],[])
        expired=dict(available,text=available['text'].replace('31 December 2026','12 December 2026'))
        assert len(approval_records(question,[expired],on=today)[1])==1
        assert 'expired' in answer_request(question,[expired],'',{},[])['answer']
        undated=dict(available,text=available['text'].split(' Valid until ')[0])
        assert approval_records(question,[undated],on=today)==([],[])
        colaba = dict(subject='Reinforcement proposal',latest='Contract CEPZ/MUM/15 OF 2025-26.')
        def reference(name, body):
            return dict(name=name,kind='reference',chunks=json.dumps([['Page 1',body]]))
        kandivali = reference('Comments.pdf','Agreement CEPZ/MUM/18 OF 2024-2025.')
        unlabelled = reference('Technical specification.pdf','Unlabelled technical record.')
        wrong_year = reference('Contract agreement.pdf','Agreement CEPZ / MUM / 15 OF 2024-25.')
        matching = reference('Contract agreement.pdf','Agreement CEPZ / MUM / 15 OF 2025-2026.')
        eligible,warnings,missing = app.contract_references(colaba,[kandivali,unlabelled,wrong_year])
        assert not eligible and len(warnings)==3 and missing[0]['status']=='missing'
        eligible,warnings,missing = app.contract_references(colaba,[kandivali,matching])
        assert eligible==[matching] and len(warnings)==1 and not missing
        clause = 'Reinforcement steel shall be grade Fe 500D. Alternative reinforcement grades require written approval.'
        embedded = reference('CEPZ contract agreement.pdf','Agreement CEPZ/MUM/15 OF 2025-26.\nClause 5.2 '+clause)
        embedded['id'] = 'agreement'
        incoming = dict(subject='Colaba reinforcement grade',latest=colaba['latest'],quotes='')
        eligible,warnings,missing = app.contract_references(incoming,[embedded])
        assert eligible==[embedded] and not missing
        evidence = app.evidence_for(incoming,'',eligible)
        with patch('engine.model_request',return_value={
            'choices':[1],'application':'The proposed Fe 550D differs from the specified Fe 500D and needs written approval.'
        }) as model:
            assessed = answer_request('Please grant approval for Fe 550D reinforcement steel.',evidence,
                                      incoming['subject'],{},[])
        assert assessed['status']=='missing' and assessed['sources']
        assert 'Clause 5.2' in assessed['answer'] and clause in assessed['answer']
        assert 'differs from the specified Fe 500D' in assessed['answer']
        assert '[Approval record required]' in assessed['answer'] and model.called
        with patch('engine.model_request',return_value={
            'choices':[1],'application':'The alternative has been approved and may be used.'
        }):
            rejected = answer_request('Please grant approval for Fe 550D reinforcement steel.',evidence,
                                      incoming['subject'],{},[])
        assert rejected['status']=='missing' and 'may be used' not in rejected['answer']
        app.init()
        servers = []
        if in_process:
            patcher = patch('engine.build_opener', return_value=InProcessModelOpener())
            patcher.start()
            os.environ['MAILAGENT_MODEL_URL'] = 'http://127.0.0.1:11434/v1/chat/completions'
        else:
            web = start(app.Handler)
            model = start(TestModel)
            servers.extend((web,model))
            os.environ['MAILAGENT_MODEL_URL'] = f'http://127.0.0.1:{model.server_port}/v1/chat/completions'
        admin = ('admin@local.test','test-passphrase-for-local-test')

        def request(path, data=None, login=admin, status=200, raw=False):
            headers = {}
            if login:
                headers['Authorization'] = 'Basic '+b64encode(':'.join(login).encode()).decode()
            if data is not None:
                headers['Content-Type'] = 'application/json'
            if in_process:
                code, result = exchange(app.Handler,path,headers,json.dumps(data).encode() if data is not None else b'',data is not None)
                assert code == status, (path,code,result)
                return result if raw else json.loads(result)
            req = Request(f'http://127.0.0.1:{web.server_port}{path}', None if data is None else json.dumps(data).encode(), headers)
            try:
                response = urlopen(req,timeout=15)
            except HTTPError as exc:
                response = exc
            with response:
                assert response.status == status, (path,response.status,response.read())
                value = response.read()
            return value if raw else json.loads(value)

        try:
            assert b'MailDr' in request('/',raw=True)
            request('/api/state',login=None,status=401)
            state = request('/api/state')
            assert state['mailbox'] is False
            contractor = request('/api/import',{'sample':'contractor.eml'})
            consultant = request('/api/import',{'sample':'consultant.eml'})
            assert contractor['mail']['sender']=='contracts@riverspan.example'
            assert 'coordinator@fabrication.example' in contractor['mail']['quotes']
            pasted = request('/api/import',dict(sender='lead@sample.test',subject='Pasted',date='11 December 2026',text='Please confirm.\n> quoted'))
            assert pasted['mail']['latest']=='Please confirm.' and 'quoted' in pasted['mail']['quotes']
            raw_mail = (app.ROOT/'samples'/'contractor.eml').read_bytes()
            imported = request('/api/import',{'eml':b64encode(raw_mail).decode()})
            assert imported == contractor
            assert len({contractor['matched'],consultant['matched'],pasted['matched']}) == 3
            def draft(intake, engine='sample'):
                id = request('/api/draft',dict(mail=intake['mail'],engine=engine))['id']
                route = '/api/draft/'+id
                return route, request(route)
            work, contract = draft(contractor)
            tech, technical = draft(consultant)
            content = contract['content']
            assert content['mode']=='both' and len(content['items'])==2
            assert 'Fe 500D' in content['paragraphs'][0] and 'R3' in content['paragraphs'][0]
            assert content['items'][1]['status']=='missing' and '[Confirm' in content['paragraphs'][1]
            used = [e for e in content['evidence'] if e['id'] in content['items'][0]['sources']]
            assert any(e['where']=='Page 1' and 'Clause 7.3' in e['text'] for e in used)
            assert any(e['where']=='Drawing Index!A2:D2' and 'B2 (Revision) = R3' in e['text'] for e in used)
            assert content['letter_name'] in content['email']
            assert technical['content']['mode']=='letter'
            assert technical['content']['profile']['name']=='Structural consultant'
            assert technical['content']['template'] != content['template']
            for route, header in [(work,'PROJECT OFFICE'),(tech,'DESIGN UNIT')]:
                word = request(route+'/word',raw=True)
                letter = Document(io.BytesIO(word))
                assert header in letter.sections[0].header.paragraphs[0].text
                assert any('Fe 500D' in p.text for p in letter.paragraphs)
                render_folder = os.getenv('MAILAGENT_TEST_EXPORT')
                if render_folder:
                    Path(render_folder,f'{header}.docx').write_bytes(word)
            target = request('/api/project',{'name':'Restricted project'})['id']
            password = request('/api/account',{'email':'reviewer@example.test','projects':['demo']})['password']
            reviewer = ('reviewer@example.test',password)
            assert len(request('/api/state',login=reviewer)['projects'])==1
            assert request(work,login=reviewer)['version']==contract['version']
            request('/api/draft',{'mail':contractor['mail']},login=None,status=401)
            request('/api/draft',{'mail':contractor['mail']},login=reviewer,status=403)
            request(work+'/regenerate',{'version':contract['version'],'index':0},login=reviewer,status=403)
            request('/api/account',{'email':'other@example.test','projects':[target]},login=reviewer,status=404)
            other_password = request('/api/account',{'email':'other@example.test','projects':[target]})['password']
            other = ('other@example.test',other_password)
            request(work,login=other,status=403)
            request('/api/source/'+used[0]['file_id'],login=other,status=403)
            request(work+'/feedback',{'version':contract['version'],'note':'Use numbered contractual paragraphs.'},login=reviewer)
            model_route, live = draft(contractor,'model')
            assert any('Use numbered contractual paragraphs.' in m['content']
                       for p in TestModel.prompts for m in p['messages'])
            assert live['content']['items'][0]['status']=='supported'
            assert any(i['status']=='missing' and 'approval' in i['question'].lower()
                       for i in live['content']['items'])
            paragraphs = list(live['content']['paragraphs'])
            paragraphs[:2] = ['Rephrase this', 'Preserve this manual edit exactly.']
            version = request(model_route+'/regenerate',{'version':live['version'],'index':0,
                       'paragraphs':paragraphs,
                       'email':'Manual covering email', 'instruction':'Keep it concise.'})['version']
            newer = request(model_route)
            assert len(newer['history'])==2 and newer['version']==version
            assert newer['content']['paragraphs'][1]=='Preserve this manual edit exactly.'
            assert newer['content']['email']=='Manual covering email'
            assert request(model_route+'/version/'+str(live['version']))['version']==live['version']
            request(model_route+'/edit',{'version':live['version']},status=409)
            for action in ('send','forward','schedule','acknowledge'):
                request('/api/'+action,{},status=404)
                request(work+'/'+action,{},status=404)
            reference = next(e for e in used if e['where']=='Page 1')
            source = '/api/source/'+reference['file_id']
            original = request(source,login=reviewer,raw=True)
            request(source+'/remove',{},login=reviewer,status=403)
            template_source = '/api/source/'+content['template']
            request(template_source+'/remove',{},status=404)
            request(source+'/remove',{})
            request(source+'/remove',{})
            assert all(f['id']!=reference['file_id'] for f in request('/api/state')['files'])
            _, next_draft = draft(contractor)
            assert all(e.get('file_id')!=reference['file_id'] for e in next_draft['content']['evidence'])
            assert request(work,login=reviewer)['content']['evidence']==content['evidence']
            assert request(source,login=reviewer,raw=True)==original
            request(source,login=other,status=403)
            retained = request(model_route)
            replacement = dict(question='Confirm grade',answer='[Confirm grade]',sources=[],status='missing')
            with patch.object(app,'agent',return_value=[replacement]) as regenerate_agent:
                request(model_route+'/regenerate',{'version':retained['version'],'index':0})
                evidence = regenerate_agent.call_args.args[1]
                assert all(e.get('file_id')!=reference['file_id'] for e in evidence)
                assert regenerate_agent.call_args.args[4]['previous_paragraph']==''
            assert request(model_route+'/version/'+str(live['version']))['content']['evidence']==live['content']['evidence']
            request('/api/revoke',{'email':reviewer[0]})
            request(work,login=reviewer,status=401)
            if os.getenv('MAILAGENT_TEST_PDF')=='1':
                pdf = request(work+'/pdf',raw=True)
                assert pdf.startswith(b'%PDF')
            print('PASS: drafting, citations, exports, reviewer isolation, reference removal, preserved sources, regeneration, version history and draft-only routes.')
        finally:
            if in_process:
                patcher.stop()
            for server in servers:
                server.shutdown()
                server.server_close()


if __name__=='__main__':
    run('--in-process' in sys.argv)

