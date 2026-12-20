# Mail Agent

Mail Agent turns a selected incoming message into a draft for human review. The dashboard stores the email text, evidence, draft versions and generated letter fields in your own installation. Copy the final email into your mail client, attach the approved letter yourself, and send it there.

## Start on Windows

1. Extract the entire ZIP to a writable folder. Install Python 3.11 or later with the Windows Python launcher. Double-click **Setup.cmd** to create the virtual environment and install the Python dependencies.
2. For PDF preview and legacy Word input, install LibreOffice. Mail Agent finds its usual Program Files installation, or you can set the executable path in the local configuration. For scanned PDFs, install Poppler and Tesseract, add `pdftoppm` to PATH, and put Tesseract on PATH or set the `TESSERACT` executable path.
3. Double-click **Launch.cmd**. Sign in at `http://127.0.0.1:8765` with the account and one-time-displayed initial password printed in the console. Use the configured email reset flow to rotate account passwords on the HTTPS deployment. Keep the console open while working.
4. Open **New draft**. Use a fictional example, paste the incoming text and its actual sender information, or import an EML file. Mail Agent displays the header sender separately from forwarded or quoted text. Attachments are listed by name. Upload any attachment you want the agent to consult as a project reference.

## Connect the drafting model

Install Ollama, start it locally, and run `ollama pull qwen2.5:7b`. The default local endpoint is `http://127.0.0.1:11434/v1/chat/completions`. In the dashboard, choose **Configured language model**. The offline engine is limited to the fictional project and provides an extractive demonstration without downloading a model.

Copy `local-config.example.json` to `local-config.json` to change the model, executable paths or storage. Keys in that file omit the `MAILAGENT_` prefix used by environment variables. Environment variables take precedence. Supported settings include `DATA`, `DATABASE`, `DOCUMENTS`, `PORT`, `MODEL_URL`, `MODEL`, `SOFFICE` and `TESSERACT`. Set `ADMIN_EMAIL` and a strong `ADMIN_PASSWORD` before first boot if you want to supply those yourself. Keep this file private if it contains secrets.

The model decides which project material to search and can request further searches before returning reviewable answers. It receives the incoming correspondence, user-provided facts, retrieved passages and approved style guidance. Returned citations must refer to sources the agent received. Citation validation checks source identity, and reviewers must confirm that each passage actually supports the claim. Question coverage, conflict detection and language quality depend on the chosen model. The model has access to a bounded search of the selected project's extracted records, with no mailbox or shell tools.

To use a compatible external model, explicitly set `ALLOW_EXTERNAL` to `1`, set an HTTPS `MODEL_URL`, choose the model in `MODEL`, and set `MODEL_KEY` if required. This authorises disclosure of the selected correspondence and retrieved context to that endpoint. Use the default local model for confidential material.

## Project and review workflow

Mail Agent separates explicit questions and requests before searching the active project references. Engineering quantities and model inputs in wind-tunnel correspondence are presented as cited source extracts. Questions about approval are flagged for follow-up when the selected records lack a matching affirmative approval.

When an incoming email identifies a contract number, only references with a verifiable matching contract number enter its evidence. The draft review shows exclusions and flags a missing agreement or specification. Include the contract number in the file name or searchable document text so Mail Agent can check it.

Upload the agreement as Reference evidence when it contains the material specifications. Mail Agent can quote the relevant clause, apply it to the proposed material or source, and separately identify whether the available records establish written approval.

To retire a reference, open **Projects**, expand the reference file, and choose **Remove**. The file drops out of future drafting and paragraph regeneration. Existing draft citations still open the retained source for users with access to the project.

- In **Projects**, create a collection and add evidence, approved style samples and Word output templates. Reference extraction supports PDF, scanned PDF, DOCX, DOC, XLSX, XLS and EML. OCR passages require comparison with the scan. Spreadsheet rows show worksheet and cell ranges, first non-empty row headings, original cell values and available number formats. For irregular workbook layouts, review the source directly. A cached formula result can be stale.
- In **Sender rules**, use an exact address, `@domain`, or `*`. Select permitted projects, tone, style files, normal output, salutation, closing, signature and a letter template. On draft intake you can override the rule and output. Selecting a multi-project profile requires a project choice. A letter template and approved style samples must belong to the project selected for use.
- **Map template fields** shows paragraph numbers. Standard tokens such as `{{body}}`, `{{subject}}` and `{{reference}}` are filled automatically. For an existing template, enter for example `4|YOUR SUBJECT HERE` for the subject. A standalone body token becomes separate Word paragraphs using the template's paragraph formatting. Keep fields in ordinary Word text runs. Content controls, text in drawings, fields inside hyperlinks and protected templates can require normalising the template first. Compare complicated layouts against the supplied original in Word and the generated PDF.
- Open the evidence panels to confirm material figures, clauses, dates and statements. Resolve bracketed fields before sending. The interface places conflict sources together when the model identifies competing records. Choose only actual enclosures. Edit letter fields or the covering/reply email, then click **Save version** before exporting. A model-generated paragraph can be regenerated alone. Compare saved versions in the draft.
- Use **Teach the agent from this review** to approve reusable wording guidance. The next draft for the same project and sender profile incorporates that guidance. For example, write “Use numbered paragraphs for replies to technical clarifications.” Keep project decisions, personal information and factual corrections in the verified source collection or confirmed facts field. Learning uses reviewer-approved guidance stored in the application and does not change model weights.
- Use **Reviewer access** to create a login identified by each reviewer's email address. Grant the projects they can review. Share the deployment URL and generated password privately. You can also copy a specific draft link from its review page. Anyone with the link still needs a login and access to its project. Generating another password for the same email rotates the credential. **Revoke access** removes the account. All reviewers assigned to a project can see its drafts and sources and can contribute revisions and approved guidance. The Windows localhost URL works on the host computer. Use the HTTPS deployment below for remote reviewers.

## Fictional acceptance walkthrough

In **New draft**, open **Contractor email**, keep the matched Contractor correspondence rule and choose **Offline fictional example**. Prepare the **Covering email and letter** draft. The first evidence item cites Clause 7.3 on page 1 of the agreement and `Drawing Index!A2:D2`, including revision R3 in B2 and Fe 500D in C2. The second item flags the missing approval for the revised pour sequence. Download the editable project-office letter and check that its filename appears in the covering email.

Repeat with **Structural consultant email**. The domain rule selects a concise technical response and the Design Unit letterhead. Try **Preview PDF** with LibreOffice installed. To exercise the real agent, repeat both samples with **Configured language model**, inspect its sources, make an edit and regenerate a single paragraph. No mailbox credentials are needed for any sample.

Run `.venv\Scripts\python.exe verify.py` for a disposable local integration check. Use `--in-process` if localhost socket connections are restricted. Set `MAILAGENT_TEST_PDF=1` to include LibreOffice PDF conversion. The test uses a controlled model response to verify the search protocol and feedback flow.

## Optional read-only mailbox

Set `IMAP_HOST`, `IMAP_USER`, `IMAP_SECRET` and optionally `IMAP_PORT` and `IMAP_FOLDER`. Use dedicated IMAP credentials restricted by your provider to reading the intended folder. This implementation uses authenticated IMAP over TLS, read-only EXAMINE, and BODY.PEEK. The administrator selects a recent message UID. Provider-specific OAuth is outside this delivery. Keep IMAP disabled if your provider cannot issue appropriately restricted credentials. The application excludes SMTP, send permissions, and send, forward, schedule and acknowledgement actions.

## Deploy the same app on a Linux VPS

1. Install Docker with Compose. Point a DNS name at the VPS. Allow inbound TCP 80 and 443 for Caddy. The configuration publishes only Caddy. Leave the app and optional model on the internal Compose network.
2. Transfer the extracted source. Copy `.env.example` to `.env` and restrict its permissions. Set your real DNS name and a strong administrator password before the first boot. Keep the app service port at 8765 for this Compose configuration.
3. Set up persistence. For a new deployment run `mkdir -p data && sudo chown -R 10001:10001 data`. To migrate the tested Windows application, stop the Windows process first, copy the full `data` directory, including any SQLite `-wal` or `-shm` files if present, and set the same ownership. If you used custom Windows storage paths, place the database at `data/mailagent.sqlite3` and document blobs in `data/documents`. Stored account passwords and project assignments migrate with the database.
4. For a model on the VPS, run `docker compose -f compose.yaml -f compose.model.yaml up -d --build`, then `docker compose -f compose.yaml -f compose.model.yaml exec ollama ollama pull qwen3:4b-instruct`. Ensure your VPS has enough RAM for your chosen model. If using an explicitly enabled external HTTPS model instead, set its variables in `.env` and run `docker compose up -d --build`.
5. Verify Caddy obtained a certificate and the dashboard challenges for credentials over HTTPS. Create a reviewer at the hosted address and test an allowed project and a denied project in a second browser profile. Rerun the fictional acceptance cases, including PDF, and test a scanned page and a legacy document before using production records. Restart the containers and confirm the drafts and profiles remain available. Back up `data` as a consistent snapshot with the service stopped.

## Verification in this delivery

Passed on Windows using the bundled Python runtime and the in-process HTTP integration test: sample onboarding, EML and paste, exact/domain/default matching, PDF and Excel citations, the unresolved approval, two editable Word letterheads, access isolation, version history, preservation of edits during paragraph regeneration, approved guidance injection, and absence of outbound mail routes. The agent/model protocol was exercised with a controlled endpoint. The sample PDF and Excel reference were rendered and inspected. The DOCX files were checked for their content and template structure.

Still to verify on the installed Windows or VPS environment: standard Windows launch and full browser interaction, live model quality, LibreOffice PDF layout, Tesseract OCR, legacy Word and Excel files, provider-specific read-only IMAP, and the hosted HTTPS and restart checks. This workspace blocked localhost socket connections and Word automation and exposed no LibreOffice or Tesseract executable.


## Hostinger invite-only pilot

Use a fresh Ubuntu VPS and a dedicated DNS hostname, such as mail.example.com.
Point its DNS A record to the VPS and allow inbound HTTPS and HTTP for Caddy.
Use a fresh deployment data directory so local projects and credentials do not
become part of the client service.

Copy the MailAgent folder to the VPS. Install Docker Engine with the Compose
plugin. Copy .env.example to .env, set MAILAGENT_DOMAIN, a dedicated admin
email and a strong admin password, and restrict .env permissions to its owner.
Configure the model before onboarding clients. The base compose file needs
a model endpoint. For colocated Ollama use compose.model.yaml and pull the
configured model. Benchmark real drafts on the VPS before inviting users.
External model processing requires explicit configuration and client consent
for confidential documents.

The application runs as UID 10001. Create the data directory and give that
UID ownership, then run docker compose up -d --build (include the model
override file if needed). Publish only ports 80 and 443 through Caddy.
Keep periodic backups of the database and documents together, and test restore.

In Client pilot, create an invitation for one client owner. Share the
generated one-time invitation link privately. The trial starts on first browser
sign-in and allows 1 project, 3 exact sender addresses across the workspace
and 10 successful generations. The owner uploads references in Projects
and assigns exact addresses to projects under Approved senders. Clients
import .eml files. Mail Agent checks the From header, which does not
authenticate the origin of an uploaded file. Drafting and paragraph
regeneration each use one generation. Expired workspaces are read-only.

Create a separate one-time Razorpay Payment Link for INR 299 for the
client and disable partial payments. Save the link under Client pilot so
the owner can open it from Plan. Verify the captured amount, currency
and intended client in the Razorpay dashboard. Then record the pay_ ID
in Client pilot to grant 30 days of Starter access. A payment ID can be
used once. Early renewals add 30 days to the existing paid term.
Starter permits 3 projects, 10 sender addresses and 40 generations per
30-day period. Renewals and payment reconciliation are manual.

Pilot workspaces have one owner. Existing reviewer accounts remain available
for legacy projects. They cannot open pilot workspaces.

Clients can open Setup guide for a step-by-step walkthrough and a fictional
draft preview. The preview creates no project and uses no generation quota.
The sample agreement, .eml, and token-based Word template can be downloaded.
Clients can upload references, writing samples, and Word templates to their
own projects. Formal letters and covering emails require a project template
with a {{body}} marker.


The launch price is INR 299 per 30 days. In Client pilot, open Plan settings
to set the Starter price and trial and Starter usage limits. Price changes
apply to new links. Saved Razorpay links retain their recorded amount. Verify
the captured currency, amount and client in Razorpay and enter the amount
with the captured payment ID when activating access.

For a dedicated UPI option, create a separate Razorpay UPI Payment Link in
Live Mode and save it under Client pilot → Razorpay billing. The client can
choose it in Plan on an Android phone, or use the standard link. Both links
must quote the same amount. After manually confirming a captured payment,
cancel any unused link in Razorpay to prevent a second payment. Recording
payment clears both choices in Mail Agent.

# Hostinger staging acceptance

Use a dedicated staging DNS name and a fresh data directory. Copy
.env.example to .env. Set MAILAGENT_DOMAIN and MAILAGENT_PUBLIC_URL to the
same hostname, with https:// in MAILAGENT_PUBLIC_URL. Set a strong admin
password before first boot. Configure your SMTP sender and credentials for
TLS on port 465. Keep the dashboard and model ports private behind Caddy.
Restrict SSH to your authorized access and verify backups can be restored.

Use the Compose files with the Ollama override if the model will run on the
VPS. Pull the configured model and check model latency with a realistic
draft. An external model requires explicit opt-in and permission to send
the relevant excerpts to its provider.

1. In an incognito browser on the staging site, request an invitation with
   a test mailbox. Approve it in Client pilot. Confirm the email arrives,
   set a password through the one-time link, and sign in. The 7-day trial
   starts at first sign-in. Confirm that reusing the invite fails.
2. Test Forgot password from the sign-in page. Confirm the email arrives,
   use it, and verify the old password and previously open sessions stop
   working. Use Sign out and verify reopening the dashboard prompts for
   credentials. Confirm signup and login rate limits on staging with test
   accounts and avoid locking out a shared test IP during the walkthrough.
3. Create an EPC PANCHDEEP staging project and approve the exact sender
   from the original Colaba .eml. Upload the CEPZ/MUM/15 agreement and only
   relevant approvals. Import the original email and generate using the
   chosen VPS model. Verify one consolidated answer on the Fe 550D approval,
   agreement clause/page citations, a timing flag for "at the earliest",
   and a missing approval flag for Electrotherm CRS Fe 550D when the exact
   current approval is absent. Check that Fe 500D and unrelated contracts
   do not count as Fe 550D approval. Do not put this project in a demo workspace.
4. In Razorpay Test Mode, if available for your standard Payment Link, try
   a full INR 299 test payment. In Live Mode, test the dedicated UPI option
   only with an authorized payment. Record the captured payment ID and
   amount under Client pilot. Confirm that Starter activates for 30 days,
   a duplicate ID is rejected, and the workspace shows the paid allowance.
   For normal pilot operations, use one standard link per client where
   possible. If using both, cancel any unused link in Razorpay after payment.
5. Review the public site and client workflow from a real phone over HTTPS.
   Keep the pilot invite-only until the model, mail, and payment checks pass.

For Hostinger KVM 2 staging, the Compose defaults run Qwen3 4B Instruct
through Ollama on the same VPS. Keep port 11434 on the Compose network. The
override disables Ollama Cloud and processes one model request at a time.
Benchmark draft latency, peak memory and accuracy on the anonymized
reinforcement-approval case before inviting clients.

Administrators can use Page editor to publish changes to the signup text,
offer dates, public contact details and the main photo. The page settings
and uploaded photo live in the application database and are covered by its
backups. Offer dates affect the public display only. Client pilot / Plan
settings still controls the amount charged.
