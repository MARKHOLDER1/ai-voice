const axios = require('axios');

const RESEND_API_KEY = process.env.RESEND_API_KEY;
const NOTIFICATION_EMAIL = process.env.NOTIFICATION_EMAIL;

// Caller-supplied text ends up in these emails, so make sure it can never be
// interpreted as HTML.
function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Sends one email to NOTIFICATION_EMAIL through Resend. Returns true on success,
 * false if Resend isn't configured or the send failed. Never throws, so an email
 * problem can't crash a live call.
 */
async function sendEmail(subject, html, attachments) {
  if (!RESEND_API_KEY || !NOTIFICATION_EMAIL) {
    console.log('Resend not configured — skipping email.');
    return false;
  }

  try {
    const body = {
      from: 'AI Receptionist <onboarding@resend.dev>',
      to: [NOTIFICATION_EMAIL],
      subject: String(subject).replace(/[\r\n]+/g, ' '),
      html
    };
    // Optional files, each as { filename, content } where content is base64 text.
    if (Array.isArray(attachments) && attachments.length) body.attachments = attachments;

    await axios.post(
      'https://api.resend.com/emails',
      body,
      {
        headers: {
          Authorization: `Bearer ${RESEND_API_KEY}`,
          'Content-Type': 'application/json'
        }
      }
    );
    return true;
  } catch (err) {
    console.error('Failed to send email:', err.response?.data || err.message);
    return false;
  }
}

/**
 * Turns the raw Claude message history into a clean, readable transcript.
 * Tool-call/tool-result entries are skipped — the email is meant to be a quick
 * read of what was said, not a debug log.
 */
function formatTranscript(messageHistory) {
  const lines = [];
  for (const msg of messageHistory) {
    if (typeof msg.content !== 'string') continue; // skip tool_use/tool_result blocks
    const speaker = msg.role === 'user' ? 'Caller' : 'Assistant';
    lines.push(`${speaker}: ${msg.content}`);
  }
  return lines.join('\n\n');
}

/**
 * Emails a transcript of the whole call once it ends.
 */
async function sendTranscriptEmail(messageHistory, callerNumber) {
  const transcript = formatTranscript(messageHistory);
  if (!transcript.trim()) return; // nothing worth emailing (e.g. call with no speech)

  const subject = `Call Transcript${callerNumber ? ' from ' + callerNumber : ''} — ${new Date().toLocaleString()}`;
  const html = `<h3>Call Transcript</h3><p>${escapeHtml(transcript).replace(/\n/g, '<br>')}</p>`;

  if (await sendEmail(subject, html)) {
    console.log('Transcript email sent.');
  }
}

/**
 * Emails Mark a structured message or callback request during the call.
 * Returns true if the email was sent.
 */
async function sendMessageEmail(fields, callerNumber) {
  const f = fields || {};
  const reason = f.reason ? String(f.reason).replace(/_/g, ' ') : '';

  const row = (label, value) =>
    value
      ? `<tr><td style="padding:4px 14px 4px 0;vertical-align:top"><b>${label}</b></td><td>${escapeHtml(value)}</td></tr>`
      : '';

  const subject =
    `${f.urgent ? 'URGENT: ' : ''}Message for Mark from ${f.caller_name || 'a caller'}` +
    `${reason ? ' (' + reason + ')' : ''}`;

  const html =
    `<h3>${f.urgent ? 'URGENT message' : 'Message'} for Mark</h3>` +
    `<table>` +
    row('Name', f.caller_name) +
    row('Callback number', f.callback_number) +
    row('Calling from', callerNumber) +
    row('Email', f.email) +
    row('Company / property', f.company_or_property) +
    row('Reason', reason) +
    row('Preferred callback time', f.preferred_callback_time) +
    row('Details', f.details) +
    `</table>` +
    `<p style="color:#666">Taken by the phone assistant. A full transcript arrives in a separate email when the call ends.</p>`;

  return sendEmail(subject, html);
}

/**
 * Emails Mark the resume built from a phone interview. The Word file is attached
 * (when it could be built) and every answer is also written out in the email itself,
 * so nothing is lost if the attachment has a problem. Returns true if the email went out.
 *
 * `data` is the normalized resume data from resumeBuilder.normalizeResumeData.
 * `docxBuffer` is the Word file as a Buffer, or null if building it failed.
 */
async function sendResumeEmail(data, docxBuffer, callerNumber) {
  const d = data || {};
  const li = (items) => (items.length ? `<ul>${items.map((i) => `<li>${escapeHtml(i)}</li>`).join('')}</ul>` : '');
  const h = (t) => `<h4 style="margin:16px 0 4px">${t}</h4>`;

  const jobs = (d.work_history || [])
    .map((j) => {
      const dates = [j.start_date, j.end_date].filter(Boolean).join(' to ');
      const head = [j.job_title, j.employer, j.location, dates].filter(Boolean).join(' | ');
      return `<p style="margin:8px 0 2px"><b>${escapeHtml(head)}</b></p>${li(j.bullets)}`;
    })
    .join('');
  const schools = (d.education || [])
    .map((e) => {
      const head = [e.school, e.program, e.location, e.graduation].filter(Boolean).join(' | ');
      return `<p style="margin:8px 0 2px"><b>${escapeHtml(head)}</b></p>${li(e.details)}`;
    })
    .join('');

  const html =
    `<h3>Resume intake: ${escapeHtml(d.name || 'unknown caller')}</h3>` +
    `<p style="color:#b45309"><b>DRAFT taken by phone and not yet reviewed.</b> ` +
    `Please check spelling, dates and contact details before anything goes to the caller.</p>` +
    (docxBuffer
      ? `<p>The formatted resume is attached as a Word file.</p>`
      : `<p style="color:#b91c1c"><b>The Word file could not be built.</b> The answers are below, and the call transcript is in a separate email.</p>`) +
    h('Contact') +
    `<p>${escapeHtml([d.name, d.city_state, d.phone, d.email].filter(Boolean).join(' | '))}<br>` +
    `Calling from: ${escapeHtml(callerNumber || 'unknown')}</p>` +
    (d.target_job ? h('Target job') + `<p>${escapeHtml(d.target_job)}</p>` : '') +
    (jobs ? h('Work history') + jobs : '') +
    (schools ? h('Education') + schools : '') +
    (d.skills && d.skills.length ? h('Skills') + `<p>${escapeHtml(d.skills.join(', '))}</p>` : '') +
    (d.certifications && d.certifications.length ? h('Certifications and licenses') + li(d.certifications) : '') +
    (d.activities && d.activities.length ? h('Volunteer work and activities') + li(d.activities) : '') +
    (d.follow_up_notes
      ? h('Notes for your follow-up call') + `<p>${escapeHtml(d.follow_up_notes)}</p>`
      : '') +
    `<p style="color:#666">Taken by the phone assistant. A full transcript arrives in a separate email when the call ends.</p>`;

  const subject = `Resume intake: ${d.name || 'unknown caller'}${d.target_job ? ' (' + d.target_job + ')' : ''}`;

  let attachments;
  if (docxBuffer) {
    // Keep the file name to plain letters and numbers so no mail program chokes on it.
    const safe = String(d.name || 'Resume').replace(/[^A-Za-z0-9 \-]/g, '').trim().slice(0, 60) || 'Resume';
    attachments = [{ filename: `Resume - ${safe}.docx`, content: docxBuffer.toString('base64') }];
  }
  return sendEmail(subject, html, attachments);
}

module.exports = { sendTranscriptEmail, sendMessageEmail, sendResumeEmail, sendEmail, escapeHtml };
