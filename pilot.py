"""Invite-only client plans and manually reconciled Razorpay payments."""
from base64 import b64decode
from contextlib import contextmanager
from email.message import EmailMessage
import hashlib
import hmac
import json
import os
import re
import secrets
from smtplib import SMTP_SSL, SMTPException
import ssl
import time
from threading import Lock
from urllib.parse import urlsplit

DAY = 86400
TERM = 30 * DAY
PLAN_DEFAULTS = dict(price=299, trial_projects=1, trial_senders=3, trial_drafts=10,
                     paid_projects=3, paid_senders=10, paid_drafts=40)
_running = set()
_generation_lock = Lock()

SCHEMA = """
CREATE TABLE IF NOT EXISTS account_links(
    token TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE REFERENCES accounts(email) ON DELETE CASCADE,
    kind TEXT NOT NULL, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS account_rate(
    action TEXT NOT NULL, client TEXT NOT NULL, window INTEGER NOT NULL, count INTEGER NOT NULL,
    PRIMARY KEY(action,client,window));
CREATE TABLE IF NOT EXISTS pilot_signup_requests(
    email TEXT PRIMARY KEY, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS pilot_settings(
    id INTEGER PRIMARY KEY CHECK(id=1), config TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS pilot_manual_upi(
    id INTEGER PRIMARY KEY CHECK(id=1), upi_id TEXT NOT NULL, qr BLOB NOT NULL, media_type TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS pilot_clients(
    email TEXT PRIMARY KEY REFERENCES accounts(email), started INTEGER,
    paid_until INTEGER NOT NULL DEFAULT 0, checkout TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS pilot_upi_submissions(
    email TEXT PRIMARY KEY REFERENCES pilot_clients(email), utr TEXT NOT NULL,
    amount INTEGER NOT NULL, submitted INTEGER NOT NULL, telegram_notified INTEGER NOT NULL DEFAULT 0);
CREATE UNIQUE INDEX IF NOT EXISTS pilot_checkout ON pilot_clients(checkout) WHERE checkout<>'';
CREATE TABLE IF NOT EXISTS pilot_projects(
    project TEXT PRIMARY KEY REFERENCES projects(id), owner TEXT NOT NULL REFERENCES pilot_clients(email),
    label TEXT NOT NULL, UNIQUE(owner,label));
CREATE TABLE IF NOT EXISTS pilot_senders(
    project TEXT REFERENCES pilot_projects(project), sender TEXT NOT NULL,
    PRIMARY KEY(project,sender));
CREATE TABLE IF NOT EXISTS pilot_usage(
    owner TEXT REFERENCES pilot_clients(email), created INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS pilot_usage_owner ON pilot_usage(owner,created);
CREATE TABLE IF NOT EXISTS pilot_payments(
    reference TEXT PRIMARY KEY, owner TEXT REFERENCES pilot_clients(email), created INTEGER NOT NULL);
"""


def migrate(c):
    if not any(col['name']=='telegram_notified' for col in c.execute('PRAGMA table_info(pilot_upi_submissions)')):
        c.execute('ALTER TABLE pilot_upi_submissions ADD COLUMN telegram_notified INTEGER NOT NULL DEFAULT 0')
    if not any(col['name']=='checkout_amount' for col in c.execute('PRAGMA table_info(pilot_clients)')):
        c.execute('ALTER TABLE pilot_clients ADD COLUMN checkout_amount INTEGER')
        c.execute("UPDATE pilot_clients SET checkout_amount=999 WHERE checkout<>''")
    if not any(col['name']=='upi_checkout' for col in c.execute('PRAGMA table_info(pilot_clients)')):
        c.execute("ALTER TABLE pilot_clients ADD COLUMN upi_checkout TEXT NOT NULL DEFAULT ''")
    if not any(col['name']=='amount' for col in c.execute('PRAGMA table_info(pilot_payments)')):
        c.execute('ALTER TABLE pilot_payments ADD COLUMN amount INTEGER')


def settings(c):
    row = c.execute('SELECT config FROM pilot_settings WHERE id=1').fetchone()
    return {**PLAN_DEFAULTS, **(json.loads(row['config']) if row else {})}


def save_settings(c, values):
    if any(type(values.get(key)) is not int or not 1<=values[key]<=100000 for key in PLAN_DEFAULTS):
        raise ValueError('Enter positive whole numbers up to 100,000 for price and limits.')
    config = {key:values[key] for key in PLAN_DEFAULTS}
    c.execute('INSERT INTO pilot_settings VALUES (1,?) ON CONFLICT(id) DO UPDATE SET config=excluded.config',
              (json.dumps(config),))


LINK_TTL = {'invite': 172800, 'reset': 1800}


def link_digest(token):
    return hashlib.sha256(token.encode()).hexdigest()


def issue_link(c,email,kind):
    origin = os.getenv('MAILAGENT_PUBLIC_URL','').rstrip('/')
    if not origin and os.getenv('MAILAGENT_TRUST_TLS_PROXY')!='1':
        origin = 'http://127.0.0.1:'+os.getenv('MAILAGENT_PORT','8765')
    else:
        parsed = urlsplit(origin)
        if parsed.scheme!='https' or not parsed.hostname or (
                parsed.username or parsed.password or parsed.path or parsed.query or parsed.fragment):
            raise ValueError('Configure the public HTTPS address for account links.')
    token = secrets.token_urlsafe(32)
    c.execute("""INSERT INTO account_links VALUES (?,?,?,?)
                 ON CONFLICT(email) DO UPDATE SET token=excluded.token,kind=excluded.kind,expires=excluded.expires""",
              (link_digest(token),email,kind,int(time.time())+LINK_TTL[kind]))
    return f'{origin}/signin#{kind}={token}'


def account_mail(email,link,kind):
    host = os.getenv('MAILAGENT_SMTP_HOST')
    sender = os.getenv('MAILAGENT_SMTP_FROM')
    if not host or not sender or not link.startswith('https://'):
        raise ValueError('Configure SMTP and the public HTTPS address before sending account emails.')
    user = os.getenv('MAILAGENT_SMTP_USER')
    secret = os.getenv('MAILAGENT_SMTP_PASSWORD')
    if bool(user)!=bool(secret):
        raise ValueError('Configure both the SMTP username and password.')
    message = EmailMessage()
    message['From'] = address(sender)
    message['To'] = email
    invitation = kind=='invite'
    message['Subject'] = 'Your MailDr trial invitation' if invitation else 'Reset your MailDr password'
    heading = 'Set your password to accept the invitation' if invitation else 'Choose a new password'
    lifetime = '48 hours' if invitation else '30 minutes'
    message.set_content(f'{heading}: {link}\n\nThis link works once and expires in {lifetime}. '
                        'If you did not request this email, you can ignore it.')
    try:
        with SMTP_SSL(host, int(os.getenv('MAILAGENT_SMTP_PORT','465')),
                      context=ssl.create_default_context(), timeout=12) as smtp:
            if user:
                smtp.login(user,secret)
            smtp.send_message(message)
    except (SMTPException,OSError):
        raise ValueError('MailDr could not send the account email. Check your SMTP settings and retry.') from None


def address(value):
    email = str(value).strip().lower()
    if len(email) > 240 or not re.fullmatch(r'[a-z0-9.!#$%&+\x27/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+', email):
        raise ValueError('Enter an exact email address.')
    return email


def status(c, email):
    row = c.execute('SELECT * FROM pilot_clients WHERE email=?', (email,)).fetchone()
    now = int(time.time())
    paid = row['paid_until'] > now
    if paid:
        end = row['paid_until'] - ((row['paid_until'] - now - 1) // TERM) * TERM
        start = end - TERM
    else:
        start = row['started'] or now
        end = start + 7 * DAY
    config = settings(c)
    prefix = 'paid_' if paid else 'trial_'
    projects, senders, drafts = (config[prefix+name] for name in ('projects','senders','drafts'))
    used = c.execute('SELECT COUNT(*) FROM pilot_usage WHERE owner=? AND created>=?', (email,start)).fetchone()[0]
    return dict(plan='Starter' if paid else 'Trial', active=bool(row['started'] and end > now),
                expires=end if row['started'] else None, projects=projects, senders=senders,
                drafts=drafts, used=used, checkout=row['checkout'],
                checkout_amount=row['checkout_amount'], upi_checkout=row['upi_checkout'], price=config['price'])


def profile(c, email):
    projects = [row[0] for row in c.execute('SELECT project FROM pilot_projects WHERE owner=?', (email,))]
    return dict(id='pilot:'+email, match='Approved senders', name='Client email reply',
                projects=projects, mode='email', styles=[], template='', mapping={},
                salutation='Dear Sir/Madam,', closing='Regards,', signature='')


def approved(c, email, project, sender):
    return c.execute("""SELECT 1 FROM pilot_senders JOIN pilot_projects USING(project)
                        WHERE owner=? AND project=? AND sender=?""",
                     (email,project,sender.strip().lower())).fetchone() is not None


def checkout_url(value):
    url = urlsplit(str(value).strip())
    if url.scheme != 'https' or url.netloc != 'rzp.io' or not re.fullmatch(r'/(?:i|l|rzp)/[A-Za-z0-9_-]+',url.path) or url.query or url.fragment:
        raise ValueError('Enter the HTTPS short payment link from Razorpay.')
    return url.geturl()


def save_checkout(c, email, method, value, amount):
    if method not in ('standard','upi'):
        raise ValueError('Choose standard checkout or UPI.')
    plan = status(c,email)
    field, other = ('checkout','upi_checkout') if method=='standard' else ('upi_checkout','checkout')
    if not value:
        quoted = plan['checkout_amount'] if plan[other] else None
        c.execute(f"UPDATE pilot_clients SET {field}='',checkout_amount=? WHERE email=?",(quoted,email))
        return
    price = plan['price']
    if type(amount) is not int or amount!=price:
        raise ValueError('The new payment link must match the current Starter price.')
    if plan[other] and plan['checkout_amount']!=price:
        raise ValueError('Remove the other checkout link at the previous price before setting a new one.')
    url = checkout_url(value)
    if url==plan[other] or c.execute(
        "SELECT 1 FROM pilot_clients WHERE email<>? AND (checkout=? OR upi_checkout=?)",
        (email,url,url)
    ).fetchone():
        raise ValueError('Use a separate Razorpay link for each client and checkout option.')
    c.execute(f'UPDATE pilot_clients SET {field}=?,checkout_amount=? WHERE email=?',(url,price,email))


def manual_upi(c):
    return c.execute('SELECT upi_id,qr,media_type FROM pilot_manual_upi WHERE id=1').fetchone()


def save_manual_upi(c, values):
    if values.get('delete_id') is True:
        c.execute("UPDATE pilot_manual_upi SET upi_id='' WHERE id=1")
        return
    if values.get('disable') is True:
        c.execute('DELETE FROM pilot_manual_upi WHERE id=1')
        return
    upi_id = str(values.get('upi_id', '')).strip()
    if len(upi_id)>128 or not re.fullmatch(r'[A-Za-z0-9._-]+@[A-Za-z0-9.-]+', upi_id):
        raise ValueError('Enter a valid merchant UPI ID.')
    previous = manual_upi(c)
    encoded = values.get('qr')
    if encoded is None and previous:
        image, media = previous['qr'], previous['media_type']
    else:
        limit = 2 * 1024 * 1024
        if not isinstance(encoded, str) or len(encoded)>4*((limit+2)//3):
            raise ValueError('Choose a JPEG or PNG QR image up to 2 MB.')
        image = b64decode(encoded, validate=True)
        if len(image)<=limit and image.startswith(b'\xff\xd8\xff') and image.endswith(b'\xff\xd9'):
            media = 'image/jpeg'
        elif len(image)<=limit and image.startswith(b'\x89PNG\r\n\x1a\n') and image.endswith(b'IEND\xaeB\x60\x82'):
            media = 'image/png'
        else:
            raise ValueError('Choose a valid JPEG or PNG QR image up to 2 MB.')
    c.execute("""INSERT INTO pilot_manual_upi VALUES (1,?,?,?)
                 ON CONFLICT(id) DO UPDATE SET upi_id=excluded.upi_id,qr=excluded.qr,media_type=excluded.media_type""",
              (upi_id,image,media))

def upi_reference(reference):
    if not re.fullmatch(r'[0-9]{12}',reference):
        raise ValueError('Enter the 12-digit UPI transaction reference (UTR).')
    return 'upi:' + reference


def submit_manual_upi(c, email, utr):
    upi = manual_upi(c)
    if not upi or not upi['upi_id']:
        raise ValueError('Manual UPI is currently unavailable.')
    reference = upi_reference(utr)
    if c.execute('SELECT 1 FROM pilot_payments WHERE reference=?',(reference,)).fetchone():
        raise ValueError('This UPI transaction reference has already been recorded.')
    c.execute("""INSERT INTO pilot_upi_submissions(email,utr,amount,submitted) VALUES (?,?,?,?)
                 ON CONFLICT(email) DO UPDATE SET utr=excluded.utr,amount=excluded.amount,submitted=excluded.submitted,telegram_notified=0
                 WHERE pilot_upi_submissions.utr<>excluded.utr""",
              (email,utr,settings(c)['price'],int(time.time())))

def record_payment(c, email, reference, amount, *, manual=False):
    if manual:
        upi = manual_upi(c)
        if not upi or not upi['upi_id']:
            raise ValueError('Configure Manual UPI first.')
        pending = c.execute('SELECT amount FROM pilot_upi_submissions WHERE email=? AND utr=?',(email,reference)).fetchone()
        reference = upi_reference(reference)
        if c.execute('SELECT 1 FROM pilot_payments WHERE reference=?',(reference,)).fetchone():
            raise ValueError('This UPI transaction reference has already been recorded.')
    elif not re.fullmatch(r'pay_[A-Za-z0-9]{8,40}',reference):
        raise ValueError('Enter the captured Razorpay payment ID.')
    now = int(time.time())
    plan = status(c,email)
    expected = (pending['amount'] if pending else plan['price']) if manual else (plan['checkout_amount'] or plan['price'])
    if type(amount) is not int or amount!=expected:
        raise ValueError(f'The captured payment must match the expected amount of INR {expected}.')
    c.execute('INSERT INTO pilot_payments(reference,owner,created,amount) VALUES (?,?,?,?)',
              (reference,email,now,amount))
    c.execute("""UPDATE pilot_clients SET paid_until=MAX(paid_until,?)+?,
                 checkout='', upi_checkout='', checkout_amount=NULL WHERE email=?""",(now,TERM,email))
    if manual:
        c.execute('DELETE FROM pilot_upi_submissions WHERE email=? AND utr=?',(email,reference[4:]))
 

def mail_proof(user, mail):
    content = json.dumps(mail, sort_keys=True, ensure_ascii=False).encode()
    return hmac.new(bytes.fromhex(user['hash']), content, hashlib.sha256).hexdigest()


@contextmanager
def generation(email):
    with _generation_lock:
        available = email not in _running
        if available:
            _running.add(email)
    try:
        yield available
    finally:
        if available:
            with _generation_lock:
                _running.remove(email)
