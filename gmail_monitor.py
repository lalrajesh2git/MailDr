"""Read-only Gmail monitoring for opted-in MailDr client accounts."""
import base64
import hashlib
import json
import logging
import os
from email.message import EmailMessage
from email.policy import SMTP
from email.utils import parseaddr
import re
import secrets
from threading import Thread
import time
from urllib.parse import urlencode
from urllib.request import Request, urlopen

import pilot

SCOPE = 'https://www.googleapis.com/auth/gmail.readonly'
COMPOSE_SCOPE = 'https://www.googleapis.com/auth/gmail.compose'
API = 'https://gmail.googleapis.com/gmail/v1/users/me'
SCHEMA = """
CREATE TABLE IF NOT EXISTS gmail_oauth_state (
    state TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES accounts(email),
    session TEXT NOT NULL, verifier TEXT NOT NULL, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS gmail_connections (
    owner TEXT PRIMARY KEY REFERENCES accounts(email), secret BLOB NOT NULL,
    started INTEGER NOT NULL, error TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS gmail_compose_connections (
    owner TEXT PRIMARY KEY REFERENCES accounts(email), secret BLOB NOT NULL);
CREATE TABLE IF NOT EXISTS gmail_exported_drafts (
    owner TEXT NOT NULL REFERENCES accounts(email), draft TEXT NOT NULL REFERENCES drafts(id) ON DELETE CASCADE,
    version INTEGER NOT NULL, PRIMARY KEY(owner,draft,version));
CREATE TABLE IF NOT EXISTS gmail_review_queue (
    owner TEXT NOT NULL REFERENCES accounts(email), draft TEXT PRIMARY KEY REFERENCES drafts(id) ON DELETE CASCADE,
    reviewed INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS gmail_senders (
    owner TEXT NOT NULL REFERENCES accounts(email), sender TEXT NOT NULL, PRIMARY KEY(owner,sender));
CREATE TABLE IF NOT EXISTS gmail_processed (
    owner TEXT NOT NULL REFERENCES accounts(email), message TEXT NOT NULL,
    result TEXT NOT NULL, subject TEXT NOT NULL DEFAULT '', PRIMARY KEY(owner,message));
"""


def enabled():
    return all(os.getenv('MAILAGENT_'+key) for key in (
        'GMAIL_CLIENT_ID','GMAIL_CLIENT_SECRET','GMAIL_TOKEN_KEY','PUBLIC_URL'))


def cipher():
    from cryptography.fernet import Fernet
    return Fernet(os.environ['MAILAGENT_GMAIL_TOKEN_KEY'].encode())


def redirect_uri():
    return os.environ['MAILAGENT_PUBLIC_URL'].rstrip('/')+'/gmail/callback'


def request(url, fields=None, access=None):
    headers = {'Authorization':'Bearer '+access} if access else {}
    if fields is not None:
        headers['Content-Type'] = 'application/x-www-form-urlencoded'
    req = Request(url,data=urlencode(fields).encode() if fields is not None else None,headers=headers)
    with urlopen(req,timeout=15) as response:
        return json.loads(response.read(40*1024*1024))


def begin(c, owner, cookie, draft=None):
    if not enabled() or not cookie:
        raise ValueError('Gmail connection is unavailable.')
    cipher()
    state, verifier = secrets.token_urlsafe(32), secrets.token_urlsafe(48)
    if draft:
        state = 'compose.'+draft+'.'+state
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip('=')
    now = int(time.time())
    c.execute("""DELETE FROM gmail_oauth_state WHERE expires<=?
                 OR (owner=? AND (state LIKE 'compose.%')=?)""",(now,owner,bool(draft)))
    c.execute('INSERT INTO gmail_oauth_state VALUES (?,?,?,?,?)',
              (state,owner,hashlib.sha256(cookie.encode()).hexdigest(),verifier,now+600))
    return 'https://accounts.google.com/o/oauth2/v2/auth?'+urlencode(dict(
        client_id=os.environ['MAILAGENT_GMAIL_CLIENT_ID'],redirect_uri=redirect_uri(),response_type='code',
        scope=COMPOSE_SCOPE if draft else SCOPE,access_type='offline',prompt='consent',state=state,login_hint=owner,
        code_challenge=challenge,code_challenge_method='S256'))


def token(**params):
    return request('https://oauth2.googleapis.com/token',dict(
        client_id=os.environ['MAILAGENT_GMAIL_CLIENT_ID'],
        client_secret=os.environ['MAILAGENT_GMAIL_CLIENT_SECRET'],**params))


def finish(db, state, code):
    if not enabled() or not state or not code:
        raise ValueError('Gmail connection was not authorized.')
    now = int(time.time())
    with db() as c:
        row = c.execute('DELETE FROM gmail_oauth_state WHERE state=? AND expires>? RETURNING *',(state,now)).fetchone()
        if not row or not c.execute('SELECT 1 FROM sessions WHERE token=? AND email=? AND expires>?',
                                   (row['session'],row['owner'],now)).fetchone():
            raise ValueError('Gmail connection expired. Sign in and try again.')
    result = token(grant_type='authorization_code',code=code,redirect_uri=redirect_uri(),code_verifier=row['verifier'])
    compose = state.startswith('compose.')
    if set(result.get('scope','').split())!={COMPOSE_SCOPE if compose else SCOPE} or not result.get('refresh_token'):
        raise ValueError('The requested Gmail permission was not granted.')
    profile = request(API+'/profile',access=result['access_token'])
    if profile.get('emailAddress','').lower()!=row['owner']:
        raise ValueError('Choose the Gmail address that matches your MailDr sign-in.')
    encrypted = cipher().encrypt(result['refresh_token'].encode())
    with db() as c:
        if compose:
            c.execute("""INSERT INTO gmail_compose_connections VALUES (?,?)
                         ON CONFLICT(owner) DO UPDATE SET secret=excluded.secret""",(row['owner'],encrypted))
            return
        c.execute("""INSERT INTO gmail_connections(owner,secret,started) VALUES (?,?,?)
                     ON CONFLICT(owner) DO UPDATE SET secret=excluded.secret,error=''""",
                  (row['owner'],encrypted,int(time.time()*1000)))


def create_letter_draft(secret, content, attachment):
    recipient = content['mail']['sender'].strip()
    if not re.fullmatch(r'[^@\s,;?&#<>]+@[^@\s,;?&#<>]+',recipient):
        raise ValueError('The incoming email has no valid reply address.')
    message = EmailMessage(policy=SMTP)
    message['To'] = recipient
    subject = content['mail']['subject'] or content['fields']['subject']
    message['Subject'] = subject if re.match(r'^re:',subject,re.I) else 'Re: '+subject
    fields = content['fields']
    message.set_content(content['email'] if content['mode']=='both' else '\n\n'.join(filter(None,(
        fields['salutation'],'Please see the attached reply.',fields['closing'],fields['signature']))))
    message.add_attachment(attachment,maintype='application',
                           subtype='vnd.openxmlformats-officedocument.wordprocessingml.document',
                           filename=content['letter_name'])
    access = token(grant_type='refresh_token',refresh_token=cipher().decrypt(secret).decode())['access_token']
    payload = {'message':{'raw':base64.urlsafe_b64encode(message.as_bytes()).decode()}}
    req = Request(API+'/drafts', json.dumps(payload).encode(), {
        'Authorization':'Bearer '+access,'Content-Type':'application/json'})
    with urlopen(req,timeout=30) as response:
        if not json.load(response).get('id'):
            raise ValueError('Gmail did not confirm draft creation.')


def ready_drafts(c, owner):
    return [dict(row) for row in c.execute(
        """SELECT drafts.id,drafts.subject FROM gmail_review_queue JOIN drafts ON drafts.id=gmail_review_queue.draft
           WHERE owner=? AND reviewed=0 ORDER BY drafts.changed DESC""",(owner,))]


def save_senders(c,owner,senders):
    if not isinstance(senders,list) or len(senders)>3 or any(not isinstance(s,str) for s in senders):
        raise ValueError('Select up to three approved senders.')
    approved = {row[0] for row in c.execute(
        'SELECT sender FROM pilot_senders JOIN pilot_projects USING(project) WHERE owner=?',(owner,))}
    selected = set(senders)
    if not selected <= approved:
        raise ValueError('Select approved senders only.')
    c.execute('DELETE FROM gmail_senders WHERE owner=?',(owner,))
    c.executemany('INSERT INTO gmail_senders VALUES (?,?)',((owner,sender) for sender in selected))


def monitoring(c, owner):
    row = c.execute('SELECT error FROM gmail_connections WHERE owner=?',(owner,)).fetchone()
    return dict(available=enabled(),connected=row is not None,error=row['error'] if row else '',
                senders=[r[0] for r in c.execute('SELECT sender FROM gmail_senders WHERE owner=?',(owner,))],
                ready=ready_drafts(c,owner),
                ambiguous=[r[0] for r in c.execute(
                    "SELECT subject FROM gmail_processed WHERE owner=? AND result='ambiguous' ORDER BY rowid DESC LIMIT 5",(owner,))])


def headers(message):
    return {h['name'].lower(): h['value'] for h in message.get('payload',{}).get('headers',[])}


def process(connection, db, draft, read_eml):
    owner = connection['owner']
    with db() as c:
        plan = pilot.status(c,owner)
        selected = {r[0] for r in c.execute('SELECT sender FROM gmail_senders WHERE owner=?',(owner,))}
        if not selected or not plan['active'] or plan['used']>=plan['drafts']:
            return
    access = token(grant_type='refresh_token',refresh_token=cipher().decrypt(connection['secret']).decode())['access_token']
    params = dict(labelIds='INBOX',q='after:'+str(max(0,connection['started']//1000-1)),maxResults=100)
    while True:
        listing = request(API+'/messages?'+urlencode(params),access=access)
        for item in listing.get('messages',[]):
            message = item['id']
            if not re.fullmatch(r'[A-Za-z0-9_-]{1,128}',message):
                continue
            with db() as c:
                if c.execute('SELECT 1 FROM gmail_processed WHERE owner=? AND message=?',(owner,message)).fetchone():
                    continue
            endpoint = API+'/messages/'+message
            meta = request(endpoint+'?format=metadata&metadataHeaders=From&metadataHeaders=Subject',access=access)
            if int(meta['internalDate'])<connection['started']:
                continue
            fields = headers(meta)
            sender = parseaddr(fields.get('from',''))[1].lower()
            if sender not in selected:
                continue
            with db() as c:
                projects = c.execute("""SELECT project FROM pilot_senders JOIN pilot_projects USING(project)
                                         WHERE owner=? AND sender=?""",(owner,sender)).fetchall()
                if len(projects)!=1:
                    c.execute('INSERT OR IGNORE INTO gmail_processed VALUES (?,?,?,?)',
                              (owner,message,'ambiguous' if projects else 'ignored',
                               fields.get('subject','')[:200] if projects else ''))
                    continue
            raw = request(endpoint+'?format=raw',access=access)
            if raw.get('sizeEstimate',0)>19*1024*1024:
                with db() as c:
                    c.execute("INSERT OR IGNORE INTO gmail_processed VALUES (?,?,'oversize','')",(owner,message))
                continue
            encoded = raw['raw']
            mail = read_eml(base64.urlsafe_b64decode(encoded+'='*(-len(encoded)%4)))
            if mail['sender'].lower()==sender:
                if not draft(connection,message,projects[0]['project'],mail):
                    return
        if not listing.get('nextPageToken'):
            return
        params['pageToken'] = listing['nextPageToken']


def start(db, draft, read_eml):
    if not enabled():
        return
    def worker():
        while True:
            with db() as c:
                connections = c.execute('SELECT * FROM gmail_connections').fetchall()
            for connection in connections:
                try:
                    with pilot.generation(connection['owner']) as available:
                        if not available:
                            continue
                        process(connection,db,draft,read_eml)
                    error = ''
                except Exception as exc:
                    logging.warning('Gmail monitoring retrying (%s).',type(exc).__name__)
                    error = 'Last inbox check could not finish. MailDr will retry.'
                with db() as c:
                    c.execute('UPDATE gmail_connections SET error=? WHERE owner=? AND secret=?',
                              (error,connection['owner'],connection['secret']))
            time.sleep(60)
    Thread(target=worker,name='gmail-monitor',daemon=True).start()
