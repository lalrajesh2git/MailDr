"""Private Telegram approvals for manually reconciled UPI payments."""
import hashlib
import hmac
import json
import logging
import os
import re
from threading import Thread
import time
from urllib.request import Request, urlopen

import pilot


class Approvals:
    def __init__(self, db, token, admin_id):
        self.db = db
        self.token = token
        self.admin_id = admin_id

    def call(self, method, **body):
        request = Request(f'https://api.telegram.org/bot{self.token}/{method}',
                          data=json.dumps(body).encode(), headers={'Content-Type':'application/json'})
        with urlopen(request, timeout=30) as response:
            result = json.load(response)
        if not result.get('ok'):
            raise RuntimeError('Telegram rejected the request')
        return result['result']

    def allowed(self, sender, chat):
        return (chat.get('type')=='private' and chat.get('id')==self.admin_id
                and sender.get('id')==self.admin_id)

    def signature(self, row):
        payload = json.dumps([row['id'],row['email'],row['utr'],row['amount'],row['submitted']])
        return hmac.new(self.token.encode(),payload.encode(),hashlib.sha256).hexdigest()[:24]

    def send_review(self, row, confirm=False):
        action = 'confirm' if confirm else 'review'
        title = 'Confirm bank credit and activate' if confirm else 'Review payment'
        prefix = 'Confirm only after checking the credit in your bank or merchant app.' if confirm else 'MailDr · Manual UPI awaiting verification'
        return self.call('sendMessage',chat_id=self.admin_id,
                         text=f"{prefix}\n\nClient: {row['email']}\nAmount: ₹{row['amount']}\nUTR: {row['utr']}",
                         reply_markup={'inline_keyboard':[[{
                             'text':title,'callback_data':f"{action}:{row['id']}:{self.signature(row)}"
                         }]]})

    def pending(self, only_unsent=False):
        query = 'SELECT rowid AS id,* FROM pilot_upi_submissions'
        if only_unsent:
            query += ' WHERE telegram_notified=0'
        with self.db() as c:
            return c.execute(query+' ORDER BY submitted LIMIT 10').fetchall()

    def notify(self):
        for row in self.pending(only_unsent=True):
            self.send_review(row)
            with self.db() as c:
                c.execute("""UPDATE pilot_upi_submissions SET telegram_notified=1
                             WHERE rowid=? AND email=? AND utr=? AND submitted=? AND amount=?""",
                          (row['id'],row['email'],row['utr'],row['submitted'],row['amount']))

    def handle_callback(self, callback):
        callback_id = callback['id']
        chat = callback.get('message',{}).get('chat',{})
        if not self.allowed(callback.get('from',{}),chat):
            self.call('answerCallbackQuery',callback_query_id=callback_id,text='Not authorized.')
            return
        match = re.fullmatch(r'(review|confirm):([0-9]{1,19}):([a-f0-9]{24})',callback.get('data',''))
        try:
            if not match:
                raise ValueError('Open /pending for current requests.')
            action, row_id, signature = match.groups()
            with self.db() as c:
                if action=='confirm':
                    c.execute('BEGIN IMMEDIATE')
                row = c.execute('SELECT rowid AS id,* FROM pilot_upi_submissions WHERE rowid=?',(row_id,)).fetchone()
                if not row or not hmac.compare_digest(signature,self.signature(row)):
                    raise ValueError('This request changed or was already handled. Open /pending.')
                if action=='confirm':
                    pilot.record_payment(c,row['email'],row['utr'],row['amount'],manual=True)
        except ValueError as exc:
            self.call('answerCallbackQuery',callback_query_id=callback_id,text=str(exc)[:190],show_alert=True)
            return
        self.call('answerCallbackQuery',callback_query_id=callback_id)
        if action=='review':
            self.send_review(row,confirm=True)
        else:
            self.call('sendMessage',chat_id=self.admin_id,
                      text=f"₹{row['amount']} recorded for {row['email']}. Starter access extended by 30 days.")

    def handle(self, update):
        if 'callback_query' in update:
            self.handle_callback(update['callback_query'])
            return
        message = update.get('message',{})
        chat = message.get('chat',{})
        sender = message.get('from',{})
        command = message.get('text','').split(' ',1)[0]
        if command in ('/start','/id') and chat.get('type')=='private' and chat.get('id')==sender.get('id'):
            details = ' Use /pending to see submitted UTRs.' if self.allowed(sender,chat) else ''
            self.call('sendMessage',chat_id=chat['id'],text=f"Your Telegram ID is {chat['id']}.{details}")
        elif command=='/pending' and self.allowed(sender,chat):
            rows = self.pending()
            if not rows:
                self.call('sendMessage',chat_id=self.admin_id,text='No UPI submissions are awaiting verification.')
            for row in rows:
                self.send_review(row)

    def run(self):
        offset = None
        while True:
            try:
                updates = self.call('getUpdates',offset=offset,timeout=15,
                                    allowed_updates=['message','callback_query'])
                for update in updates:
                    self.handle(update)
                    offset = update['update_id']+1
                if self.admin_id is not None:
                    self.notify()
            except Exception as exc:
                logging.warning('Telegram approval worker retrying (%s).',type(exc).__name__)
                time.sleep(15)


def start(db):
    token = os.getenv('MAILAGENT_TELEGRAM_BOT_TOKEN','').strip()
    admin = os.getenv('MAILAGENT_TELEGRAM_ADMIN_ID','').strip()
    if not token:
        return
    if not re.fullmatch(r'[0-9]+:[A-Za-z0-9_-]+',token) or (admin and not re.fullmatch(r'[1-9][0-9]{0,18}',admin)):
        logging.warning('Telegram approval settings are invalid.')
        return
    Thread(target=Approvals(db,token,int(admin) if admin else None).run,
           name='telegram-approvals',daemon=True).start()
