'use strict';
const q = id => document.getElementById(id);
const node = (tag, opts={}, ...children) => {
  const el = document.createElement(tag);
  for (const [k,v] of Object.entries(opts)) {
    if (k.startsWith('on')) el.addEventListener(k.slice(2),v);
    else if (v !== undefined && v !== null) el[k] = v;
  }
  el.append(...children.flat().filter(v=>v!==null && v!==undefined));
  return el;
};
const card = (...items) => node('div',{className:'card'},items);
const bar = (...items) => node('div',{className:'bar'},items);
const text = (value,cls='') => node('p',{className:cls},value);
const label = (name,input) => node('label',{},name,input);
const input = (value='',attrs={}) => node('input',{value,...attrs});
const area = (value='',attrs={}) => node('textarea',{value,...attrs});
const heading = title => node('h1',{},title);
const details = (caption, ...body) => node('details',{},node('summary',{},caption),body);
const modes = [['email','Email reply'],['letter','Formal letter'],['both','Covering email and letter']];
const fieldNames = ['reference','date','addressee','subject','references','salutation','enclosures','copy_to','closing','signature'];
const select = (choices,value,attrs={}) => {
  const el=node('select',attrs,...choices.map(([id,name])=>node('option',{value:id,textContent:name})));
  if(value!==undefined) el.value=value;
  return el;
};
const picks = el => [...el.selectedOptions].map(o=>o.value).filter(Boolean);
const list = values => values.map(x=>[x.id,x.name]);
let state, intake, draftId=null;

async function api(path, data) {
  const response = await fetch('/api/'+path, data===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
  const value = await response.json();
  if(!response.ok) throw Error(value.error || response.statusText);
  return value;
}
function run(fn) {
  return async event => {
    event?.preventDefault();
    const button = event?.currentTarget;
    const disable = button?.tagName==='BUTTON';
    if(disable) button.disabled=true;
    q('notice').textContent='';
    try { await fn(); } catch(err) { q('notice').textContent=err.message; }
    finally { if(disable) button.disabled=false; }
  };
}
const btn = (name,fn,primary=false) => node('button',{type:'button',className:primary?'primary':'',onclick:run(fn)},name);
const link = (name,url,download) => node('a',{className:'button',href:url,target:download?'_self':'_blank',rel:'noopener',download},name);
const show = (...items) => q('view').replaceChildren(...items);
function formatDate(value) {
  return new Date(value).toLocaleString('en-IN',{dateStyle:'medium',timeStyle:'short'});
}
async function refresh() {
  state=await api('state');
  q('identity').textContent=state.email;
  const planSummary=q('plan-summary');
  planSummary.hidden=!state.pilot;
  if(state.pilot) {
    const plan=state.pilot;
    const approved=new Set(state.senders.map(item=>item.sender)).size;
    const metric=(name,value)=>node('div',{className:'workspace-metric'},
      node('span',{},name),node('strong',{},value));
    planSummary.replaceChildren(
      node('div',{className:'workspace-metric workspace-plan'},node('span',{},'Current plan'),
        node('strong',{},plan.active?plan.plan:'Read-only'),btn('View plan',pilotPlan)),
      metric('Projects',state.projects.length+' / '+plan.projects),
      metric('Approved senders',approved+' / '+plan.senders),
      metric('Generations left',plan.active?String(Math.max(0,plan.drafts-plan.used)):'0'));
  }
  const recent=select([['',state.drafts.length?'Recent drafts':'No recent drafts'],
    ...state.drafts.map(d=>[d.id,(d.subject||'Untitled draft')+' · '+formatDate(d.changed)])], '',
    {className:'recent-drafts',ariaLabel:'Recent drafts',disabled:!state.drafts.length});
  recent.options[0].disabled=true;
  recent.addEventListener('change',run(async()=>{
    const id=recent.value;
    recent.value='';
    if(id) await review(id);
  }));
  const setup = select([['','Setup guide'],
    ['0','1. Create a project for your contract'],
    ['1','2. Upload agreements and references'],
    ['2','3. Add your Word template or writing sample'],
    ['3','4. Approve the sender’s email address'],
    ['4','5. Import an email and review the reply']], '',
    {className:'setup-menu',ariaLabel:'Setup guide'});
  setup.options[0].disabled=true;
  setup.addEventListener('change',run(()=>{
    const step=Number(setup.value);
    setup.value='';
    setupGuide(step);
  }));
  const draftNavigation=node('div',{className:'nav-drafts'},
    state.admin||state.pilot?btn('New draft',newDraft):null,recent,
    state.pilot?gmailReviewButton():null);
  const navigation=node('div',{className:'nav-main'},node('div',{className:'nav-links'},btn('Projects',()=>projects()),
    ...(state.admin?[btn('Sender rules',rules),btn('Reviewer access',accounts),btn('Client pilot',pilotAdmin),btn('Page editor',editSignupPage)]:[]),
    ...(state.pilot?[btn('Overview',clientOverview),btn('Approved senders',pilotSenders),btn('Gmail inbox',openGmailInbox)]:[])),
    draftNavigation);
  q('nav').replaceChildren(navigation);
  if (state.pilot||state.admin) {
    q('nav').append(node('div',{className:'nav-shortcuts'},
      state.pilot?btn('Plan',pilotPlan):null,setup));
  }
}
async function encoded(file) {
  if(!file) throw Error('Choose a file.');
  if(file.size>19*1024*1024) throw Error('Choose a file under 19 MB.');
  const url=await new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>resolve(reader.result);
    reader.onerror=reject;
    reader.readAsDataURL(file);
  });
  return url.split(',')[1];
}
function emailView(mail,expanded=false) {
  return card(node('h2',{},mail.subject||'Incoming email'),
    text('From '+mail.sender+(mail.date?' · '+mail.date:'')),
    node('pre',{},mail.latest),
    mail.quotes?(expanded?node('section',{},node('h3',{},'Quoted correspondence'),node('pre',{},mail.quotes)):
      details('Quoted correspondence',node('pre',{},mail.quotes))):null,
    text(mail.attachments.length?'Attachments: '+mail.attachments.join(', '):'No listed attachments','quiet compact'));
}
function expandMail(title,content,restore) {
  const titleId='expanded-mail-title';
  const opener=document.activeElement;
  const close=btn('Close full view',()=>dialog.close());
  const dialog=node('dialog',{className:'expanded-mail'},
    bar(node('h2',{id:titleId},title),close),content);
  dialog.setAttribute('aria-labelledby',titleId);
  dialog.addEventListener('close',()=>{
    restore?.();
    dialog.remove();
    opener?.focus();
  },{once:true});
  document.body.append(dialog);
  dialog.showModal();
  close.focus();
}
function incomingExpand(mail) {
  return btn('Expand incoming email',()=>expandMail('Incoming email',emailView(mail,true)));
}
function newDraft() {
  draftId=null;
  intake=null;
  if(state.pilot && (!state.pilot.active || state.pilot.used>=state.pilot.drafts)) return pilotPlan();
  const file=input('',{type:'file',accept:'.eml'});
  const sender=input('',{type:'email'});
  const subject=input();
  const date=input('',{placeholder:'11 December 2026'});
  const body=area('',{rows:8});
  const load=async (data,sample=false)=>{
    intake=await api('import',data);
    draftSetup(sample);
  };
  const demo=state.projects.some(x=>x.id==='demo')?card(node('h2',{},'Fictional examples'),
    bar(btn('Contractor email',()=>load({sample:'contractor.eml'},true)),
        btn('Structural consultant email',()=>load({sample:'consultant.eml'},true)))):null;
  const clipboard=card(node('h2',{},'Paste email'),node('form',{},
    label('Actual sender address',sender),label('Subject',subject),label('Date',date),
    label('Message, including any quoted correspondence',body),
    btn('Review incoming email',()=>load({sender:sender.value,subject:subject.value,date:date.value,text:body.value}),true)));
  const sources=[card(node('h2',{},'Import email'),label('Email file',file),
    bar(btn('Manual Import .eml',async()=>load({eml:await encoded(file.files[0])})),
        (state.pilot||state.admin)?btn('Auto Email Import',openGmailInbox):null))];
  if(state.mailbox) {
    const uids=select([]); 
    sources.push(card(node('h2',{},'Read-only mailbox'),
      bar(btn('List recent message UIDs',async()=>{
        const r=await api('mailbox'); uids.replaceChildren(...r.uids.map(uid=>node('option',{value:uid,textContent:uid})));
      }),uids,btn('Read selected UID',()=>load({uid:uids.value})))));
  }
  show(heading('New draft'),demo,node('div',{className:'grid'},state.pilot?null:clipboard,node('div',{},sources)));
}
function draftSetup(sample) {
  const matched=state.rules.find(r=>r.id===intake.matched);
  const profile=select([['','Select a sender rule'],...state.rules.map(r=>[r.id,r.name+' ('+r.match+')'])],matched?.id||'');
  const project=select([]);
  const mode=select(modes);
  const template=select([]);
  const facts=area('',{placeholder:'Enter confirmed facts and their provenance'});
  const letter=input();
  const enclosures=select([],undefined,{multiple:true,size:4});
  const engine=select(sample?[['model','Configured language model'],['sample','Offline fictional example']]:[['model','Configured language model']],sample?'sample':'model');
  function files() {
    const values=[...new Set([...intake.mail.attachments,...state.files.filter(f=>f.project===project.value).map(f=>f.name)])];
    enclosures.replaceChildren(...values.map(value=>node('option',{value,textContent:value})));
    const templates=state.files.filter(f=>f.project===project.value&&f.kind==='template');
    template.replaceChildren(node('option',{value:'',textContent:'Use sender template or default format'}),
      ...templates.map(f=>node('option',{value:f.id,textContent:f.name})));
  }
  function ruleChanged() {
    const choice=state.rules.find(r=>r.id===profile.value);
    const possible=state.projects.filter(p=>choice?.projects.includes(p.id) &&
      (!state.pilot || state.senders.some(s=>s.project===p.id && s.sender===intake.mail.sender.toLowerCase())));
    const choices=possible.length===1?list(possible):[['','Select a project'],...list(possible)];
    project.replaceChildren(...choices.map(([value,textContent])=>node('option',{value,textContent})));
    mode.value=choice?.mode||'email';
    files();
  }
  profile.addEventListener('change',ruleChanged);
  project.addEventListener('change',files);
  ruleChanged();
  show(heading('Prepare reply'),node('div',{className:'grid'},node('section',{},incomingExpand(intake.mail),emailView(intake.mail)),card(
    text(matched?'Matched rule: '+matched.name+' ('+matched.match+')':'No available sender rule matched. Choose a permitted profile.','quiet'),
    node('form',{},state.pilot?null:label('Sender profile',profile),label('Project',project),
      label('Draft output',mode),state.pilot?null:label('Drafting engine',engine),
      label('Confirmed facts',facts),label('Word template (optional)',template),
      label('Letter filename, if applicable',letter),label('Selected enclosures',enclosures),
      btn('Prepare draft',async()=>{
        if(!project.value) throw Error('Choose a project with this sender on its approved list.');
        q('notice').textContent='Preparing draft. Model searches can take a moment.';
        const d=await api('draft',{mail:intake.mail,proof:intake.proof,rule:profile.value,project:project.value,
          mode:mode.value,template:template.value,facts:facts.value,engine:engine.value,letter_name:letter.value,enclosures:picks(enclosures)});
        q('notice').textContent='';
        await refresh(); await review(d.id);
      },true)))));
}
function reviewBackground(id, picker, items) {
  const panel = details('Optional background research',
    text('Select a paragraph marked Needs verification or Conflicting records. Contract clauses and approvals are checked against project records.'),
    text('Enter a general topic and omit client names, agreement numbers, and confidential details.'));
  const tools = [
    ['web-search', 'Enable web search', 'Search query sent to Wikipedia', 'Search Wikipedia', 'Web sources'],
    ['background', 'Enable AI background', 'General topic', 'Generate AI background', 'AI background · verify before use']
  ];
  for (const [action, name, field, button, title] of tools) {
    const topic = input('',{maxLength:240});
    const results = node('div',{ariaLive:'polite'});
    let revision = 0;
    const search = btn(button,async()=>{
      if (topic.value.trim().length<3) throw Error('Enter at least three characters.');
      const request = ++revision;
      results.replaceChildren(text('Working…'));
      try {
        const value = await api('draft/'+id+'/'+action,{index:picker.selectedIndex,topic:topic.value.trim()});
        if (request!==revision) return;
        const body = action==='web-search'
          ? (value.sources.length ? node('ul',{},value.sources.map(source=>node('li',{},
              node('a',{href:source.url,target:'_blank',rel:'noopener noreferrer'},source.title),
              text(source.publisher+' · '+source.excerpt)))) : text('No sources found.'))
          : text(value.background);
        results.replaceChildren(node('h3',{},title),body);
      } catch (error) {
        if (request===revision) results.replaceChildren(text(error.message,'flag'));
      }
    });
    const controls = node('div',{hidden:true},label(field,topic),search,results);
    const toggle = node('input',{type:'checkbox',onchange:()=>{
      controls.hidden=!toggle.checked;
      if (!toggle.checked) reset();
    }});
    const reset = ()=>{
      ++revision;
      topic.value='';
      results.replaceChildren();
    };
    const update = ()=>{
      reset();
      toggle.checked=false;
      controls.hidden=true;
      toggle.disabled=!['missing','conflict'].includes(items[picker.selectedIndex]?.status);
    };
    picker.addEventListener('change',update);
    update();
    panel.append(node('div',{},node('label',{},toggle,' '+name),controls));
  }
  return panel;
}

async function review(id, position=0) {
  draftId=id;
  const data=await api('draft/'+id);
  if(draftId!==id) return;
  const d=data.content;
  const hasAIBackground=d.items.some(item=>item.ai_background);
  const backgroundNotice='Parts of this draft use AI general knowledge. Verify them against your project records before sending.';
  const replyTitle=d.mode==='both'?'Covering email':'Email reply';
  const email=area(d.email,{rows:10,ariaLabel:replyTitle});
  const draftWarning=()=>d.model?text('AI-generated draft. The sender should verify the contents before sending.','draft-warning'):null;
  const replyEditor=node('div',{},email,draftWarning());
  const expandReply=btn('Expand draft reply',()=>{
    expandMail(replyTitle,node('div',{},email,draftWarning()),()=>replyEditor.prepend(email));
  });
  const paragraphs=d.paragraphs.map(p=>area(p,{rows:4}));
  const fields=Object.fromEntries(fieldNames.filter(k=>k!=='enclosures').map(k=>[k,area(d.fields[k]||'',{rows:2})]));
  const changes=()=>({version:data.version,paragraphs:paragraphs.map(p=>p.value),email:email.value,
    fields:Object.fromEntries(Object.entries(fields).map(([k,e])=>[k,e.value]))});
  const statusLabels={missing:'Needs verification',supported:'Supported',extracts:'Source extract',conflict:'Conflicting records'};
  const picker=select(paragraphs.map((_,i)=>[String(i),'Paragraph '+(i+1)]));
  picker.selectedIndex=paragraphs.length?Math.min(position,paragraphs.length-1):-1;
  const selectedEvidence=node('div');
  const pageLinks=node('div',{className:'bar page-links'});
  const selectedParagraph=node('div');
  const issues=d.extraction.flatMap(f=>f.warnings.map(w=>text(f.name+' · '+w,'flag')));
  const prior=select(data.history.map(h=>[h.id,formatDate(h.created)+' · '+h.author]),data.history[1]?.id||data.version);
  const diff=node('div');
  const correction=area('',{placeholder:'Example: Use numbered paragraphs for engineering clarifications. Keep facts and private details out of this correction.'});
  const emailSource=select([['auto','Check for conflicting edits'],['paragraphs','Use edited paragraphs'],['editor','Use email editor text']]);
  const format=select([['letter','Formal letter'],['email','Email reply'],['both','Email with letter attached']],d.mode);
  const savedChanges=JSON.stringify(changes());
  const compileFinal=async()=>{
    const position=picker.selectedIndex;
    await api('draft/'+id+'/compile',{...changes(),mode:format.value,email_source:emailSource.value});
    await review(id,position);
    q('notice').textContent='Final draft compiled and saved for review.';
  };
  const approveAndSend=async()=>{
    if (format.value!==d.mode || JSON.stringify(changes())!==savedChanges) {
      throw Error('Compile your latest changes before approving the reply.');
    }
    const recipient=d.mail.sender.trim();
    if (!/^[^@\s,;?&#<>]+@[^@\s,;?&#<>]+$/.test(recipient)) {
      throw Error('The incoming email has no valid reply address.');
    }
    const subject=d.mail.subject||d.fields.subject||'';
    const replySubject=/^re:\s*/i.test(subject)?subject:'Re: '+subject;
    const message=d.mode==='letter'
      ? [d.fields.salutation,'Please see the attached reply.',d.fields.closing,d.fields.signature].filter(Boolean).join('\n\n')
      : d.email;
    if (!message.trim()) throw Error('Compile a reply before sending.');
    const latest=await api('draft/'+id);
    if (draftId!==id) return;
    if (latest.version!==data.version || JSON.stringify(changes())!==savedChanges) {
      throw Error('The draft changed. Review the latest version and compile your edits before sending.');
    }
    const draftPath='draft/'+id+'/gmail-draft';
    const gmailAccess=d.mode!=='email'?await api(draftPath):null;
    const gmailResult=node('div',{ariaLive:'polite'});
    const gmailAction=fn=>async()=>{
      try { await fn(); } catch(error) { gmailResult.replaceChildren(text(error.message,'flag')); }
    };
    const gmail=new URL('https://mail.google.com/mail/');
    gmail.search=new URLSearchParams({view:'cm',fs:'1',to:recipient,su:replySubject,body:message}).toString();
    expandMail('Approve and send',node('div',{},
      text('To: '+recipient),text('Subject: '+replySubject),
      ...(gmailAccess?.available?[
        gmailAccess.connected?btn('Create Gmail draft with Word letter',gmailAction(async()=>{
          if (JSON.stringify(changes())!==savedChanges) throw Error('Compile your latest changes first.');
          const result=await api(draftPath,{version:data.version});
          const ready=link('Open Gmail Drafts',result.url);
          gmailResult.replaceChildren(text(result.existing
            ?'This version was already saved to Gmail Drafts.'
            :'The Gmail draft is ready with the Word letter attached.'),ready);
          ready.focus();
        }),true):btn('Connect Gmail draft access',gmailAction(async()=>{
          const response=await api(draftPath+'-connect',{});
          location.assign(response.url);
        }),true),
        gmailResult,
        text('Gmail draft access is optional. Review the message and click Send in Gmail.'),
        ...(gmailAccess.connected?[btn('Disconnect Gmail draft access',gmailAction(async()=>{
          await api(draftPath+'-disconnect',{});
          gmailResult.closest('dialog').close();
          q('notice').textContent='Gmail draft access disconnected.';
        }))]:[])
      ]:[]),
      ...(d.mode==='email'?[]:[
        text('Download the final letter and attach it in Gmail before sending.'),
        link('Download final letter','/api/draft/'+id+'/word',d.letter_name),
      ]),
      ...(d.items.some(item=>['missing','conflict'].includes(item.status))?
        [text('This draft has unresolved items. Review them before sending.','flag')]:[]),
      link(gmailAccess?.available?'Open Gmail for manual attachment':'Open in Gmail',gmail.toString())));
  };
  const options=details('Export and share',node('div',{className:'draft-options-list'},
    ...(d.mode==='email'?[]:[
      link('Download Word','/api/draft/'+id+'/word',d.letter_name),
      link('Download PDF','/api/draft/'+id+'/pdf',d.letter_name.replace(/\.docx$/i,'.pdf'))]),
    ...(d.mode==='letter'?[]:[btn('Copy email text',async()=>{
      await navigator.clipboard.writeText(email.value);
      q('notice').textContent='Email text copied.';
    })]),
    btn('Copy draft link',async()=>{
      await navigator.clipboard.writeText(location.origin+'/?draft='+id);
      q('notice').textContent='Draft link copied. Only accounts with access to this project can open it.';
    })));
  options.className='draft-options';
  options.addEventListener('focusout',event=>{
    if (!options.contains(event.relatedTarget)) options.open=false;
  });
  options.addEventListener('keydown',event=>{
    if (event.key==='Escape') {
      options.open=false;
      options.querySelector('summary').focus();
    }
  });
  const controls=node('div',{className:'draft-toolbar',role:'group',ariaLabel:'Draft actions'},
    bar(btn('Save version',async()=>{await api('draft/'+id+'/edit',changes());await review(id,picker.selectedIndex);}),
      btn('Compile final draft',compileFinal),
      d.mode==='email'?null:link('Preview PDF','/api/draft/'+id+'/pdf')),
    bar(options,btn('Approve and send',approveAndSend,true)));
  const body=details('Letter fields',...Object.entries(fields).map(([k,e])=>label(k.replaceAll('_',' '),e)),
    text('Selected enclosures: '+d.fields.enclosures));
  const formatNotice=node('p',{className:'quiet',ariaLive:'polite'});
  const preview=node('div');
  const replyPanel=node('section',{className:'card reply-pane'},label('Draft format',format),formatNotice,preview);
  let previewUpdates=[];
  const renderPreview=()=>{
    const mode=format.value;
    const changed=mode!==d.mode;
    preview.replaceChildren();
    previewUpdates=[];
    formatNotice.hidden=!changed;
    formatNotice.textContent=changed?'Preview only. Compile final draft to save this format.':'';
    if (mode!=='email') {
      const letter=node('article',{className:'letter-preview',ariaLabel:'Current draft letter',tabIndex:0});
      const previewContent=()=>{
        const field=name=>fields[name].value.trim();
        return [
          ...['reference','date','addressee'].map(field).filter(Boolean).map(value=>text(value)),
          field('subject')?node('h3',{},field('subject')):null,
          ...['references','salutation'].map(field).filter(Boolean).map(value=>text(value)),
          ...paragraphs.map(editor=>editor.value.trim()).filter(Boolean).map(value=>text(value)),
          ...['closing','signature'].map(field).filter(Boolean).map(value=>text(value)),
          d.fields.enclosures&&d.fields.enclosures!=='None'?text('Enclosures: '+d.fields.enclosures):null,
          field('copy_to')?text('Copy to: '+field('copy_to')):null
        ].filter(Boolean);
      };
      previewUpdates.push(()=>letter.replaceChildren(...previewContent()));
      preview.append(bar(node('h2',{},'Draft letter'),btn('Expand draft letter',()=>{
        expandMail('Draft letter',node('article',{className:'letter-preview'},previewContent()));
      })),letter);
      const warning=draftWarning();
      if (warning) preview.append(warning);
    }
    if (mode!=='letter') {
      if (!changed) {
        preview.append(bar(node('h2',{},replyTitle),expandReply),replyEditor);
      } else {
        const heading=mode==='both'?'Covering email':'Email reply';
        const name=d.letter_name;
        const emailPreview=node('article',{className:'letter-preview'});
        previewUpdates.push(()=>{
          const message=mode==='both'
            ? 'Please refer to the accompanying letter, “'+name.replace(/\.docx$/i,'')+'” ('+name+').'
            : paragraphs.map(editor=>editor.value.trim()).filter(Boolean).join('\n\n');
          emailPreview.replaceChildren(...[fields.salutation.value,message,fields.closing.value,fields.signature.value]
            .filter(Boolean).map(value=>text(value)));
        });
        preview.append(node('h2',{},heading),emailPreview);
      }
    }
    if (mode!=='email') preview.append(body);
    previewUpdates.forEach(update=>update());
  };
  format.addEventListener('change',renderPreview);
  for (const editor of [...paragraphs,...Object.values(fields)]) editor.addEventListener('input',()=>{
    previewUpdates.forEach(update=>update());
  });
  renderPreview();
  const edits=paragraphs.map((p,i)=>{
    const instruction=input('',{placeholder:'Revision instruction'});
    return node('div',{className:'paragraph-editor'},label('Paragraph '+(i+1),p),d.model&&(state.admin||(state.pilot?.active&&state.pilot.used<state.pilot.drafts))?bar(instruction,btn('Regenerate this paragraph',async()=>{
      q('notice').textContent='Regenerating this paragraph.';
      await api('draft/'+id+'/regenerate',{...changes(),index:i,instruction:instruction.value});
      q('notice').textContent='';
      await review(id,i);
    })):null);
  });
  function displayParagraph() {
    const i=picker.selectedIndex;
    const item=d.items[i];
    const sources=(item?.sources||[]).map(id=>d.evidence.find(e=>e.id===id)).filter(Boolean);
    selectedParagraph.replaceChildren(edits[i]||text('No generated paragraphs.','quiet'));
    const approvalNeeded=item?.answer.includes('[Approval record required]');
    const reviewStatus=approvalNeeded?'Written approval needed':
      item?.answer.includes('[Check coverage]')?'Check email coverage':
      item?.answer.includes('[Drafting failed]')?'Drafting failed':
      item?.answer.includes('[Confirm deadline]')?'Deadline needs confirmation':statusLabels[item?.status]||item?.status;
    selectedEvidence.replaceChildren(
      ...(item?[text(reviewStatus,
        approvalNeeded||item.status==='missing'?'flag':'quiet'),text(item.question,'compact')]:[]),
      ...(item?.ai_background?[text('Includes AI general knowledge · verify before use','flag')]:[]),
      ...sources.map(source=>details(source.where,text(source.file,'quiet compact'),node('pre',{},source.text))),
      ...(!sources.length?[text('No citations for this paragraph.','quiet compact')]:[]));
    const links=new Map();
    sources.filter(source=>source.file_id).forEach(source=>{
      const page=source.where.match(/^Page (\d+)/)?.[1];
      const pdf=page&&/\.pdf$/i.test(source.file);
      const url='/api/source/'+source.file_id+(pdf?'#page='+page:'');
      if(!links.has(url)) links.set(url,link(pdf?'View PDF page '+page:'Open '+source.file,url));
    });
    pageLinks.replaceChildren(...links.values());
  }
  picker.addEventListener('change',displayParagraph);
  displayParagraph();
  show(heading(d.mail.subject||'Review draft'),text(d.profile.name+' · Version '+data.version,'quiet compact'),
    ...(hasAIBackground?[text(backgroundNotice,'flag')]:[]), controls,
    ...(d.mode==='email'?[details('Final draft options',label('Email text to use',emailSource))]:[]),
    node('div',{className:'review-workspace'},
      node('section',{className:'card evidence-pane'},node('h2',{},'Evidence and unresolved items'),selectedEvidence,
        issues.length?details('Document notes',...issues):null),
      node('section',{className:'card incoming-pane'},bar(node('h2',{},'Incoming email'),incomingExpand(d.mail)),emailView(d.mail)),
      replyPanel,
      node('section',{className:'card generated-pane'},node('h2',{},'Generated paragraphs'),
        label('Select paragraph',picker),selectedParagraph,pageLinks)),
    reviewBackground(id,picker,d.items),
    details('Compare saved versions',bar(prior,btn('Compare',async()=>{
      const old=(await api('draft/'+id+'/version/'+prior.value)).content;
      const rows=[];
      d.paragraphs.forEach((p,i)=>{if(p!==old.paragraphs[i]) rows.push(card(text('Paragraph '+(i+1)),node('pre',{},node('del',{},old.paragraphs[i]||'')),node('pre',{},node('ins',{},p))));});
      if(d.email!==old.email) rows.push(card(text('Email'),node('pre',{},node('del',{},old.email)),node('pre',{},node('ins',{},d.email))));
      if(JSON.stringify(d.fields)!==JSON.stringify(old.fields)) rows.push(card(text('Letter fields'),...Object.keys(d.fields).filter(k=>d.fields[k]!==old.fields[k]).map(k=>text(k+': '+old.fields[k]+' → '+d.fields[k]))));
      diff.replaceChildren(...(rows.length?rows:[text('No differences.')]));
    })),diff),
    details('Teach the agent from this review',label('Reusable style correction for this project and sender profile',correction),
      btn('Approve correction for future drafts',async()=>{
        await api('draft/'+id+'/feedback',{version:data.version,note:correction.value});
        q('notice').textContent='Correction saved for future model drafts.';
      })));
}
async function uploadLargeReference(project, file, progress) {
  if(file.size>100*1024*1024) throw Error('Choose a PDF up to 100 MB.');
  const {upload,chunk_size}=await api('pdf-upload/start',{project,name:file.name,size:file.size});
  try {
    for(let offset=0;offset<file.size;offset+=chunk_size) {
      const data=await encoded(file.slice(offset,offset+chunk_size));
      const result=await api('pdf-upload/chunk',{upload,offset,data});
      progress.textContent='Uploading PDF · '+Math.floor(result.received/file.size*100)+'%';
    }
    progress.textContent='Indexing the original PDF…';
    await api('pdf-upload/finish',{upload});
  } catch(error) {
    try { await api('pdf-upload/cancel',{upload}); } catch {}
    throw error;
  }
}
function projects(initialRole='reference') {
  draftId=null;
  const name=input(), file=input('',{type:'file'}), project=select(list(state.projects));
  const kind=select([['reference','Reference evidence'],['style','Approved style sample'],['template','Word output template']],initialRole);
  const canManage=state.admin||state.pilot?.active;
  const progress=node('p',{role:'status',className:'quiet compact'});
  const contract=input('',{placeholder:'CEPZ/MUM/15',maxLength:120});
  show(heading('Projects'),canManage?node('div',{className:'grid project-tools'},
    card(node('h2',{},'Create a project'),node('form',{},
      label('Project name',name),label('Governing contract number (optional)',contract),btn('Create project',async()=>{
        await api('project',{name:name.value,contract:contract.value}); await refresh(); projects();
      },true))),
    card(node('h2',{},'Add project documents'),state.projects.length?node('form',{},
      label('Project',project),label('File role',kind),label('File',file),
      text('For a large PDF, select Reference evidence and choose the original file (up to 100 MB). Click Add file and keep this page open until indexing finishes. Other uploads are limited to 19 MB.','quiet'),
      progress,
      btn('Add file',async()=>{
        const selected=file.files[0];
        if(!selected) throw Error('Choose a file.');
        progress.textContent='';
        if(selected.size>19*1024*1024 && kind.value==='reference' && /\.pdf$/i.test(selected.name)) {
          try { await uploadLargeReference(project.value,selected,progress); }
          finally { progress.textContent=''; }
        } else {
          await api('upload',{project:project.value,kind:kind.value,data:await encoded(selected),name:selected.name});
        }
        await refresh(); projects(kind.value);
        q('notice').textContent=selected.name+' added. Open its entry to check any indexing warnings.';
      },true)):text('Create a project before uploading documents.','quiet'))):null,
    ...state.projects.map(p=>card(node('h2',{},p.name),
      canManage?projectContractSettings(p):null,
      ...state.files.filter(f=>p.id===f.project).map(f=>details(f.name+' · '+f.kind,
        ...JSON.parse(f.warnings).map(w=>text(w,'flag')),
        bar(link('Open file','/api/source/'+f.id),
          (state.admin||state.pilot?.active)&&f.kind==='reference'?btn('Remove',async()=>{
            if(!window.confirm('Remove '+f.name+' from future drafts? Existing citations will still open the file.')) return;
            await api('source/'+f.id+'/remove',{});
            await refresh();
            projects();
            q('notice').textContent=f.name+' removed from future drafts. Existing citations still work.';
          }):null))))));
}
function projectContractSettings(project) {
  const number=input(project.contract||'',{placeholder:'CEPZ/MUM/15',maxLength:120});
  return details(project.contract?'Governing contract · '+project.contract:'Set governing contract',
    text('MailDr uses this number to check references when the incoming email gives no contract number.','quiet'),
    label('Governing contract number',number),
    btn('Save governing contract',async()=>{
      await api('project/contract',{project:project.id,contract:number.value});
      await refresh(); projects();
      q('notice').textContent='Governing contract saved.';
    }));
}
function rules(selected='') {
  draftId=null;
  const r=state.rules.find(x=>x.id===selected)||{projects:[],styles:[],mapping:{}};
  const choose=select([['','New rule'],...state.rules.map(x=>[x.id,x.name+' ('+x.match+')'])],selected);
  choose.addEventListener('change',()=>rules(choose.value));
  const name=input(r.name), match=input(r.match,{placeholder:'contractor@example.org, @example.org, or *'});
  const projects=select(list(state.projects),undefined,{multiple:true,size:5});
  const styles=select(list(state.files.filter(f=>f.kind==='style')),undefined,{multiple:true,size:4});
  [...projects.options].forEach(o=>o.selected=r.projects.includes(o.value));
  [...styles.options].forEach(o=>o.selected=r.styles.includes(o.value));
  const template=select([['','No letter template'],...list(state.files.filter(f=>f.kind==='template'))],r.template||'');
  const tone=area(r.tone), salutation=input(r.salutation), closing=input(r.closing), signature=area(r.signature);
  const mode=select(modes,r.mode||'email');
  const map=Object.fromEntries([...fieldNames,'body'].map(name=>[name,input(r.mapping?.[name]||'',{placeholder:'4|exact marker'})]));
  const preview=node('pre');
  const update=()=>{const f=state.files.find(x=>x.id===template.value); preview.textContent=f?JSON.parse(f.chunks).map(([i,value])=>i+'  '+value).join('\n'):'';};
  template.addEventListener('change',update);update();
  show(heading('Sender rules'),card(node('form',{},label('Rule to edit',choose),label('Profile name',name),label('Match',match),
    label('Permitted project collections',projects),label('Tone and drafting guidance',tone),label('Approved style samples',styles),
    label('Word template for letters',template),label('Salutation',salutation),label('Closing',closing),
    label('Signature block',signature),label('Usual output',mode),
    details('Map template fields',text('Standard double-brace fields such as {{subject}} are filled automatically. To replace other text, enter its paragraph number, a vertical bar, and the exact marker.'),
      preview,...Object.entries(map).map(([name,el])=>label(name.replaceAll('_',' '),el))),
    btn('Save rule',async()=>{
      const result=await api('rule',{id:selected,match:match.value,name:name.value,projects:picks(projects),tone:tone.value,styles:picks(styles),
        template:template.value,salutation:salutation.value,closing:closing.value,signature:signature.value,mode:mode.value,
        sample_intro:r.sample_intro, mapping:Object.fromEntries(Object.entries(map).filter(([,x])=>x.value).map(([k,x])=>[k,x.value]))});
      await refresh();rules(result.id);
    },true))));
}
function accounts() {
  draftId=null;
  const email=input('',{type:'email'}), projects=select(list(state.projects),undefined,{multiple:true,size:5});
  const credentials=node('pre');
  const accountList=node('div',{},...state.accounts.map(a=>card(text(a.email+' · '+a.role),
    a.role==='reviewer'?bar(btn('Edit access',()=>{
      email.value=a.email;
      [...projects.options].forEach(o=>o.selected=JSON.parse(a.projects).includes(o.value));
    }),btn('Revoke access',async()=>{
      if(!window.confirm('Revoke access for '+a.email+'?')) return;
      await api('revoke',{email:a.email});
      await refresh();accounts();
    })):null)));
  show(heading('Reviewer access'),card(node('form',{},
    label('Reviewer email address',email),label('Projects to share',projects),
    btn('Create account or rotate password',async()=>{
      const result=await api('account',{email:email.value,projects:picks(projects)});
      const info='Dashboard: '+location.origin+'\nEmail: '+email.value+'\nPassword: '+result.password;
      await refresh();accounts();q('share-result').textContent=info;
    },true)),text('Share the hosted HTTPS address and credentials with the reviewer yourself. Rotating a password invalidates the previous password.','quiet'),
    credentials),accountList);
  credentials.id='share-result';
}
q('sign-out').addEventListener('click',run(async()=>{
  await api('logout',{});
  location.replace('/signin');
}));
run(async()=>{
  await refresh();
  const params=new URLSearchParams(location.search);
  const shared=params.get('draft');
  if(shared) {
    await review(shared);
    if(params.has('gmailDrafts')) {
      q('notice').textContent=params.get('gmailDrafts')==='connected'
        ?'Gmail draft access connected. Click Approve and send to create your Gmail draft.'
        :'Gmail draft access was not connected. Check the Google account and permission, then try again.';
      history.replaceState(null,'','/?draft='+encodeURIComponent(shared));
    }
  }
  else if(state.pilot && new URLSearchParams(location.search).has('gmail')) openGmailInbox();
  else if(state.pilot) clientOverview();
  else if(state.admin) newDraft();
  else projects();
})();



function pilotPlan() {
  const plan=state.pilot;
  show(heading('Plan'),node('section',{className:'card plan-overview'},
    node('h2',{},'Starter'),
    node('p',{className:'plan-price'},'₹'+plan.price,' ',node('small',{},'per 30 days')),
    text(plan.active?plan.plan+' ends '+formatDate(plan.expires*1000):'Your workspace is read-only.'),
    text(plan.projects+' projects · '+plan.senders+' approved senders · '+plan.used+' of '+plan.drafts+' generations used'),
    text('Each new draft or regenerated paragraph uses one generation.','quiet'),
    !state.razorpay_enabled?node('div',{className:'payment-coming-soon'},
      node('strong',{},'Razorpay'),node('span',{},'Coming soon')):
    plan.upi_checkout||plan.checkout?node('div',{className:'bar payment-actions'},
      plan.upi_checkout?link('Pay ₹'+plan.checkout_amount+' by UPI',plan.upi_checkout):null,
      plan.checkout?link('Pay ₹'+plan.checkout_amount+' through Razorpay',plan.checkout):null):
      (!state.manual_upi_id?text('Ask your account administrator for a payment link.'):null),
    plan.upi_checkout?text('On Android, open Pay by UPI and choose Google Pay (GPay), Amazon Pay UPI, Paytm, or another available app. Pay once.','quiet'):null,
    state.manual_upi_id?node('section',{className:'manual-upi'},
      node('h3',{},'Pay ₹'+plan.price+' by Manual UPI'),
      node('img',{src:'/api/pilot/manual-upi/qr',alt:'Merchant UPI payment QR code'}),
      text('UPI ID · '+state.manual_upi_id),
      manualUpiSubmission()):null,
    text('Access is updated after your administrator verifies payment.','quiet')));
}

function refreshGmailBadge() {
  const badge=q('gmail-review-badge');
  if(!badge) return;
  const count=state.gmail?.ready.length||0;
  badge.hidden=count===0;
  badge.textContent=count+' draft'+(count===1?'':'s')+' ready for review';
}

function gmailReviewButton() {
  const badge=btn('Drafts ready for review',openGmailInbox);
  badge.id='gmail-review-badge';
  badge.className='gmail-review-badge';
  const count=state.gmail?.ready.length||0;
  badge.hidden=count===0;
  badge.textContent=count+' draft'+(count===1?'':'s')+' ready for review';
  return badge;
}

function gmailAdminSetup() {
  const setup=state.gmail_setup;
  show(heading('Auto Email Import'),
    card(node('h2',{},'Google OAuth setup for administrators'),
      text(setup.available?'Google OAuth settings are installed. Test the connection with a client account.':
        'Complete this setup once before clients connect their mailboxes.'),
      node('ol',{},
        node('li',{},node('h3',{},'Enable the Gmail API'),
          text('Select your MailDr staging project in Google Cloud. Open APIs & Services → Library and enable Gmail API.'),
          link('Open Google Cloud Console','https://console.cloud.google.com/')),
        node('li',{},node('h3',{},'Configure the consent screen'),
          text('In Google Auth Platform, complete Branding. In Audience, choose External for personal Gmail accounts and add the MailDr sign-in address under Test users. Keep the app in Testing for the pilot.'),
          text('In Data Access, add this read-only Gmail scope.'),
          node('code',{},'https://www.googleapis.com/auth/gmail.readonly')),
        node('li',{},node('h3',{},'Create the web application client'),
          text('In Google Auth Platform → Clients, choose Create client → Web application. Add this exact Authorized redirect URI.'),
          setup.redirect?node('pre',{},setup.redirect):text('Configure the public HTTPS address first.','flag')),
        node('li',{},node('h3',{},'Install the credentials on Hostinger'),
          text('Open the Hostinger Web Console. In the MailDr deployment directory, add the Google client ID and client secret to the private .env file. Generate the token encryption key once and keep it when changing clients. Restart the dashboard service after saving.'),
          details('Show settings and commands',
            node('pre',{},[
              'cd /opt/maildr-staging/MailAgent',
              'chmod 600 .env',
              'docker exec mailagent-dashboard-1 python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"',
              '',
              'In the private .env file, set:',
              'MAILAGENT_GMAIL_CLIENT_ID=<Google client ID>',
              'MAILAGENT_GMAIL_CLIENT_SECRET=<Google client secret>',
              'MAILAGENT_GMAIL_TOKEN_KEY=<generated key>',
              '',
              'docker compose -f compose.yaml -f compose.model.yaml -f compose.staging.yaml up -d --no-deps dashboard'
            ].join('\n')))),
        node('li',{},node('h3',{},'Connect a test inbox'),
          text('Sign in as the test client. Open New draft → Auto Email Import, choose approved senders, and connect Gmail. Send a test email from a selected sender and look for the red drafts-ready badge.'))),
      link('Google Gmail authorization guide','https://developers.google.com/workspace/gmail/api/auth/web-server')));
}
async function openGmailInbox() {
  draftId=null;
  if(state.admin) return gmailAdminSetup();
  const inbox=state.gmail;
  const result=new URLSearchParams(location.search).get('gmail');
  if(result) history.replaceState(null,'','/');
  inbox.ready=(await api('gmail/ready')).ready;
  refreshGmailBadge();
  const addresses=[...new Set(state.senders.map(item=>item.sender))].sort();
  const checks=addresses.map(address=>[address,input('',{type:'checkbox',checked:inbox.senders.includes(address)})]);
  show(heading('Auto Email Import'),
    card(node('h2',{},'1. Choose approved senders'),
      text('Choose up to 3 approved email addresses. Each sender must point to one project for automatic drafting.'),
      ...checks.map(([address,checkbox])=>node('label',{className:'payment-verification'},checkbox,address)),
      bar(checks.length?btn('Save monitored senders',async()=>{
        const senders=checks.filter(([,checkbox])=>checkbox.checked).map(([address])=>address);
        if(senders.length>3) throw Error('Select up to three approved senders.');
        await api('gmail/senders',{senders});
        await refresh(); await openGmailInbox(); q('notice').textContent='Monitored senders saved.';
      },true):null,btn('Manage approved senders',pilotSenders))),
    card(node('h2',{},'2. Connect Gmail'),
      label('Gmail address',input(state.email,{type:'email',readOnly:true})),
      !inbox.available?text('Gmail connection is awaiting administrator setup. You can choose your senders now.','quiet'):null,
      result==='failed'?text('Gmail could not be connected. Use your MailDr sign-in address and try again.','flag'):null,
      inbox.connected?text('Gmail connected. MailDr checks for new messages.'):null,
      text('Review drafts in MailDr and send the final reply from your email app.','quiet'),
      inbox.error?text(inbox.error,'flag'):null,
      inbox.available?(inbox.connected?btn('Disconnect Gmail',async()=>{
        await api('gmail/disconnect',{}); await refresh(); await openGmailInbox();
      }):btn('Connect Gmail',async()=>{
        const response=await api('gmail/connect',{});
        location.assign(response.url);
      },true)):null),
    card(node('h2',{className:inbox.ready.length?'gmail-ready-title':''},
      inbox.ready.length+' draft'+(inbox.ready.length===1?'':'s')+' ready for review'),
      ...inbox.ready.map(item=>bar(btn(item.subject||'Untitled draft',()=>review(item.id)),
        btn('Mark reviewed',async()=>{
          await api('gmail/reviewed',{draft:item.id}); await openGmailInbox();
        }))),
      ...inbox.ambiguous.map(subject=>text('Choose a project manually for this email: '+(subject||'No subject'),'quiet'))));
}

setInterval(async()=>{
  if(!state?.gmail || document.hidden) return;
  try {
    state.gmail.ready=(await api('gmail/ready')).ready;
    refreshGmailBadge();
  } catch {} // The next refresh will retry.
},30000);

function manualUpiSubmission() {
  const pending=state.manual_upi_pending[0];
  const utr=input(pending?.utr||'',{inputMode:'numeric',maxLength:12});
  return node('section',{className:'manual-upi-submission'},
    node('h3',{},'Submit UPI payment details'),
    text('After paying, enter the 12-digit UTR from your UPI receipt. Your administrator will verify the payment.','quiet'),
    label('MailDr sign-in email',input(state.email,{readOnly:true,type:'email'})),
    label('12-digit UPI transaction reference (UTR)',utr),
    pending?text('₹'+pending.amount+' submitted · Awaiting verification','quiet'):null,
    btn(pending?'Update UTR':'Submit UTR',async()=>{
      await api('pilot/manual-upi/submit',{utr:utr.value});
      await refresh(); pilotPlan(); q('notice').textContent='UTR saved. Awaiting administrator verification.';
    },true));
}

function pilotSenders() {
  const address=input('',{type:'email'});
  const project=select(list(state.projects));
  show(heading('Approved senders'),card(
    text('Enter the exact From address from the original email. Approve only the senders you need for each project. You can add more later.'),
    state.pilot.active&&state.projects.length?node('form',{},label('Project',project),label('Sender email',address),
      bar(btn('Approve sender',async()=>{
        await api('pilot/sender',{project:project.value,sender:address.value});
        await refresh(); pilotSenders();
      },true),btn('Continue',()=>state.senders.length?newDraft():clientOverview()))):null,
    ...state.senders.map(s=>bar(text(s.sender+' · '+state.projects.find(p=>p.id===s.project)?.name),
      state.pilot.active?btn('Remove',async()=>{
        await api('pilot/sender',{...s,remove:true}); await refresh(); pilotSenders();
      }):null))));
}

async function editSignupPage() {
  draftId=null;
  let page=await api('page-editor');
  const fields=Object.fromEntries(Object.entries(page.content).map(([key,value])=>{
    if(key==='benefits') return [key,area(value.join('\n'),{rows:5})];
    if(key==='signup_help') return [key,area(value,{rows:3,maxLength:300})];
    const type=key.startsWith('offer_')?'date':key==='regular_price'?'number':
      key==='contact_email'?'email':key==='contact_phone'?'tel':'text';
    return [key,input(String(value),{type})];
  }));
  const file=input('',{type:'file',accept:'image/jpeg,image/png'});
  const restore=input('',{type:'checkbox'});
  const photo=node('img',{className:'editor-photo',alt:'Currently published signup photo'});
  const updatePhoto=()=>{
    photo.src='/static/maildr-assistant.jpg?v='+page.revision;
    restore.disabled=!page.has_photo;
  };
  updatePhoto();
  const field=(title,key)=>label(title,fields[key]);
  show(heading('Signup page editor'),
    node('div',{className:'grid'},
      card(node('h2',{},'Signup page text'),
        field('Tagline','tagline'),field('Headline','headline'),field('Audience line','audience'),
        field('Benefits, one per line','benefits'),field('Invitation heading','signup_heading'),
        field('Invitation instructions','signup_help')),
      node('div',{},
        card(node('h2',{},'Offer and contact'),
          field('Regular price before discount (INR)','regular_price'),
          field('Offer start date (optional)','offer_start'),field('Offer end date (optional)','offer_end'),
          text('Offer dates use India time. Change the amount customers pay in Client pilot under Plan settings.','quiet compact'),
          field('Public support email (optional)','contact_email'),field('Public support phone (optional)','contact_phone')),
        card(node('h2',{},'Signup photo'),photo,label('Replace photo (JPEG or PNG, up to 2 MB)',file),
          field('Photo description','photo_alt'),label('Restore the default photo',restore)))),
    bar(btn('Publish changes',async()=>{
      const uploaded=file.files[0];
      if(uploaded&&restore.checked) throw Error('Choose a replacement or restore the default photo.');
      if(uploaded) {
        if(uploaded.size>2*1024*1024) throw Error('Choose a photo up to 2 MB.');
        const decoded=await createImageBitmap(uploaded);
        decoded.close();
      }
      const content=Object.fromEntries(Object.entries(fields).map(([key,control])=>[key,
        key==='benefits'?control.value.split(/\r?\n/).map(line=>line.trim()).filter(Boolean):
        key==='regular_price'?control.valueAsNumber:control.value]));
      page=await api('page-editor',{revision:page.revision,content,
        photo:uploaded?await encoded(uploaded):undefined,restore_photo:restore.checked});
      file.value='';
      restore.checked=false;
      updatePhoto();
      q('notice').textContent='Signup page changes published.';
    },true),link('Open public signup page','/signin?signup=1')));
}

function manualUpiBilling() {
  const upiId=input(state.manual_upi_id||'');
  const image=input('',{type:'file',accept:'image/png,image/jpeg'});
  const client=select(state.pilot_clients.map(item=>[item.email,item.email]));
  const reference=input('',{inputMode:'numeric',maxLength:12});
  const amount=input('',{type:'number',min:'1',step:'1'});
  const confirmed=input('',{type:'checkbox'});
  return card(node('h2',{},'Manual UPI'),
    label('Merchant UPI ID',upiId),label('Merchant QR image (PNG or JPEG, up to 2 MB)',image),
    state.manual_upi_has_qr?node('img',{className:'manual-upi-qr',src:'/api/pilot/manual-upi/qr',alt:'Current merchant UPI QR code'}):null,
    bar(btn('Save Manual UPI',async()=>{
      const file=image.files[0];
      await api('pilot/manual-upi',{upi_id:upiId.value,qr:file?await encoded(file):undefined});
      await refresh(); pilotAdmin(); q('notice').textContent='Manual UPI settings saved.';
    },true),state.manual_upi_id?btn('Delete UPI ID',async()=>{
      await api('pilot/manual-upi',{delete_id:true});
      await refresh(); pilotAdmin(); q('notice').textContent='UPI ID deleted. Manual UPI is hidden from clients.';
    }):null),
    state.manual_upi_id?node('section',{},
      node('h3',{},'Verify a Manual UPI payment'),
      text('Match the client, amount and transaction reference against the credit in your bank or merchant app.'),
      ...state.manual_upi_pending.map(item=>bar(
        text(item.email+' · ₹'+item.amount+' · Awaiting verification'),
        btn('Review submitted UTR',()=>{
          client.value=item.email;
          reference.value=item.utr;
          amount.value=item.amount;
          confirmed.checked=false;
          reference.focus();
        }))),
      label('Client',client),label('UPI transaction reference (UTR)',reference),
      label('Received amount in rupees · expected ₹'+state.pilot_settings.price,amount),
      node('label',{className:'payment-verification'},confirmed,'I verified this credit in my bank or merchant app'),
      btn('Activate or extend Starter by 30 days',async()=>{
        if(!client.value) throw Error('Select a client first.');
        if(!confirmed.checked) throw Error('Confirm the credit in your bank or merchant app first.');
        await api('pilot/manual-payment',{email:client.value,reference:reference.value,amount:amount.valueAsNumber,confirmed:true});
        await refresh(); pilotAdmin(); q('notice').textContent='Manual UPI payment recorded. Starter access updated.';
      },true)):null);
}

function pilotAdmin() {
  const email=input('',{type:'email'});
  const credentials=area('',{readOnly:true,rows:4});
  const clients=select(state.pilot_clients.map(c=>[c.email,c.email]));
  const url=input('',{type:'url'});
  const upiUrl=input('',{type:'url'});
  const reference=input();
  const confirmed=input('',{type:'checkbox'});
  const amount=input('',{type:'number',min:'1',step:'1'});
  const config=state.pilot_settings;
  const fields=Object.fromEntries(Object.keys(config).map(key=>[
    key,input(String(config[key]),{type:'number',min:'1',max:'100000',step:'1'})]));
  const expected=text('');
  const updateExpected=()=>{
    const client=state.pilot_clients.find(c=>c.email===clients.value);
    expected.textContent=client?'Expected payment · ₹'+(client.checkout_amount||config.price):'Invite a client first.';
    url.value=client?.checkout||'';
    upiUrl.value=client?.upi_checkout||'';
    amount.value='';
    confirmed.checked=false;
  };
  clients.addEventListener('change',updateExpected);
  updateExpected();
  const limitFields=type=>[
    label('Projects',fields[type+'_projects']),label('Approved sender addresses',fields[type+'_senders']),
    label('Draft generations',fields[type+'_drafts'])];
  show(heading('Client pilot'),
    state.signup_requests?.length?card(node('h2',{},'Signup requests'),
      ...state.signup_requests.map(request=>bar(text(request.email),
        btn('Approve and email invitation',async()=>{
          await api('pilot/signup-approve',{email:request.email});
          await refresh(); pilotAdmin(); q('notice').textContent='Invitation sent.';
        })))):null,
    details('Plan settings · ₹'+config.price+' per 30 days',
      label('Starter price in rupees',fields.price),
      node('div',{className:'grid'},
        node('section',{},node('h3',{},'7-day trial'),...limitFields('trial')),
        node('section',{},node('h3',{},'Starter'),...limitFields('paid'))),
      text('Saved links keep their quoted price. The limits apply to all clients on the corresponding plan.','quiet'),
      btn('Save plan settings',async()=>{
        await api('pilot/settings',Object.fromEntries(Object.entries(fields).map(([key,field])=>[key,field.valueAsNumber])));
        await refresh(); pilotAdmin(); q('notice').textContent='Plan settings saved.';
      },true)),
    card(node('h2',{},'Invite a client'),label('Client email',email),btn('Create invitation',async()=>{
      const result=await api('pilot/invite',{email:email.value});
      credentials.value=result.link;
      await refresh();
      clients.replaceChildren(...state.pilot_clients.map(c=>node('option',{value:c.email,textContent:c.email})));
      clients.value=email.value.trim().toLowerCase(); updateExpected();
    },true),label('One-time invitation link to share privately',credentials)),
    manualUpiBilling(),
    card(node('h2',{},'Razorpay billing'),label('Client',clients),
      text('Create separate Razorpay links for ₹'+config.price+'. Verify one payment and cancel any unused link in Razorpay.'),
      ...[['standard','Standard Razorpay link',url],['upi','Razorpay UPI Payment Link',upiUrl]].map(([method,title,field])=>
        node('div',{},label(title,field),bar(
          btn('Save '+(method==='upi'?'UPI':'standard')+' link',async()=>{
            if(!field.value.trim()) throw Error('Enter the payment link first.');
            await api('pilot/link',{email:clients.value,url:field.value,amount:config.price,method}); await refresh(); updateExpected();
          }),
          btn('Remove from MailDr',async()=>{
            await api('pilot/link',{email:clients.value,url:'',method}); await refresh(); updateExpected();
          })))),
      expected,label('Captured Razorpay payment ID',reference),label('Captured amount in rupees',amount),
      node('label',{className:'payment-verification'},confirmed,'I verified the payment, currency and client in Razorpay'),
      btn('Activate or extend Starter',async()=>{
        if(!confirmed.checked) throw Error('Verify the payment in Razorpay first.');
        await api('pilot/payment',{email:clients.value,reference:reference.value,amount:amount.valueAsNumber});
        await refresh(); pilotAdmin();
      },true),
      ...state.pilot_clients.map(c=>text(c.email+' · '+(c.expires?c.plan+' · '+(c.active?'ends ':'expired ')+formatDate(c.expires*1000):'Invitation pending')))));
}

function clientOverview() {
  draftId=null;
  if(state.pilot.active && !state.projects.length) return setupGuide();
  const ready=state.pilot.active&&state.pilot.used<state.pilot.drafts&&state.senders.length>0;
  const latest=state.drafts.slice(0,5);
  show(heading('Workspace overview'),
    node('div',{className:'grid overview-grid'},
      card(node('h2',{},'Next action'),
        state.pilot.active?
          (ready?text('Import an email from an approved sender to start a reply.'):
            text(state.pilot.used>=state.pilot.drafts?'Your generation allowance has been used.':'Approve a sender before importing an email.')):
          text('Your plan has expired. You can still open and review saved drafts.'),
        bar(ready?btn('New draft',newDraft,true):state.pilot.active&&state.pilot.used<state.pilot.drafts?
          btn('Approve a sender',pilotSenders,true):btn('View plan',pilotPlan,true),
          btn('Setup guide',()=>setupGuide()))),
      card(node('h2',{},'Recent drafts'),
        ...latest.map(d=>node('div',{className:'workspace-row'},
          btn(d.subject||'Untitled draft',()=>review(d.id)),text(formatDate(d.changed),'quiet compact'))),
        latest.length?null:text('Your drafts will appear here after you create your first reply.','quiet'))));
}

function setupGuide(index=0,demo=false) {
  draftId=null;
  const steps=[
    ['Create a project','Name a project for one contract or job. Keep unrelated agreements in separate projects.',
      state.projects.length?text('Projects available · '+state.projects.length,'quiet'):null,
      btn('Open Projects',()=>projects())],
    ['Upload reference documents','In Projects, choose the project and select Reference evidence. Add the agreement, specifications, and any written approvals. Check the upload for extraction warnings.',
      demo?link('Download sample agreement','/api/demo/reference','Agreement extract.pdf'):null,
      btn('Upload references',()=>projects('reference'))],
    ['Add your format','MailDr uses a professional writing style and a standard letter format by default. To use your own layout, upload a Word .docx with {{body}} on its own line. To match your writing style, upload an Approved style sample.',
      demo?link('Download sample Word template','/api/demo/template','Technical letterhead.docx'):null,
      btn('Upload a template',()=>projects('template')),btn('Upload a style sample',()=>projects('style'))],
    ['Approve a sender','Add the exact From address to the project. Only an approved address can generate replies in a client workspace.',
      demo?text('Sample sender · contracts@riverspan.example'):null,
      state.pilot?btn('Open Approved senders',pilotSenders):btn('Open Sender rules',()=>rules())],
    ['Import and review an email','Import the original .eml. Choose Email reply, Formal letter, or Covering email and letter. For letters, use the default format or select a saved Word template. Review each paragraph and its evidence before editing or copying the final reply.',
      demo?link('Download sample email','/api/demo/email','contractor.eml'):null,
      demo?btn('Preview the sample draft',showSetupDemo,true):btn('Start a draft',newDraft,true)]
  ];
  const [title,instructions,...actions]=steps[index];
  const arrow=node('span',{className:'setup-arrow'});
  arrow.setAttribute('aria-hidden','true');
  const checklist=node('ol',{className:'setup-checklist'},...steps.map(([name],i)=>{
    const control=btn(name,()=>setupGuide(i,demo));
    if(i===index) control.setAttribute('aria-current','step');
    return node('li',{},node('span',{className:'setup-number'},String(i+1)),control);
  }));
  show(heading(demo?'Setup demo':'Set up MailDr'),
    node('div',{className:'setup-layout'},
      node('section',{className:'card setup-index'},node('h2',{},'Setup steps'),checklist),
      node('div',{},
        node('div',{className:'setup-flow'},
          node('section',{className:'card setup-step'},
            text('Step '+(index+1)+' of '+steps.length,'quiet compact'),
            node('h2',{},title),text(instructions)),
          arrow,
          node('section',{className:'card setup-actions'},node('h2',{},'Actions'),bar(...actions))),
        bar(index>0?btn('Back',()=>setupGuide(index-1,demo)):null,
          index<steps.length-1?btn('Next',()=>setupGuide(index+1,demo),true):null,
          btn(demo?'Back to setup guide':'Try the setup demo',()=>setupGuide(0,!demo))))));
}

async function showSetupDemo() {
  const demo=await api('demo');
  const draft=demo.items.map(i=>i.answer).join('\n\n');
  show(heading('Sample draft'),text('Fictional Canal Crossing · Demo preview'),
    bar(btn('Back to demo',()=>setupGuide(4,true)),btn('Set up my project',()=>setupGuide())),
    node('div',{className:'grid'},
      card(node('h2',{},'Incoming email'),incomingExpand(demo.mail),emailView(demo.mail)),
      card(node('h2',{},'Draft reply'),btn('Expand draft reply',()=>expandMail('Draft reply',node('pre',{},draft))),
        ...demo.items.map(item=>details(item.question,node('pre',{},item.answer),
          ...item.sources.map(id=>demo.evidence.find(e=>e.id===id)).filter(Boolean)
            .map(e=>text(e.file+' · '+e.where,'quiet')))))));
}
