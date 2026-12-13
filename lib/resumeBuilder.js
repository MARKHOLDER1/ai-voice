const {
  Document, Packer, Paragraph, TextRun, AlignmentType, LevelFormat, BorderStyle, TabStopType
} = require('docx');

// Turns the answers collected on a resume-intake call into a clean, chronological
// resume (a Word file). Everything here is defensive: the answers come from a phone
// conversation, so any field can be missing, the wrong type, or far too long.

const MAX_JOBS = 12;
const MAX_SCHOOLS = 6;
const MAX_BULLETS = 6;
const MAX_LIST = 25;
const MAX_TEXT = 400;

const FONT = 'Calibri';

function text(value, max = MAX_TEXT) {
  if (value === undefined || value === null) return '';
  return String(value).replace(/\s+/g, ' ').trim().slice(0, max);
}

function list(value, max = MAX_LIST) {
  if (!Array.isArray(value)) return [];
  return value.map((v) => text(v)).filter(Boolean).slice(0, max);
}

function objects(value, max) {
  if (!Array.isArray(value)) return [];
  return value.filter((v) => v && typeof v === 'object').slice(0, max);
}

// Cleans up the raw tool input into exactly the shape the document needs.
function normalizeResumeData(raw) {
  const d = raw && typeof raw === 'object' ? raw : {};
  return {
    name: text(d.caller_name, 100),
    city_state: text(d.city_state, 100),
    phone: text(d.phone, 40),
    email: text(d.email, 120),
    target_job: text(d.target_job, 150),
    work_history: objects(d.work_history, MAX_JOBS).map((j) => ({
      job_title: text(j.job_title, 120),
      employer: text(j.employer, 120),
      location: text(j.location, 100),
      start_date: text(j.start_date, 40),
      end_date: text(j.end_date, 40),
      bullets: list(j.duties, MAX_BULLETS)
    })),
    education: objects(d.education, MAX_SCHOOLS).map((e) => ({
      school: text(e.school, 150),
      location: text(e.location, 100),
      program: text(e.degree_or_program, 150),
      graduation: text(e.graduation, 40),
      details: list(e.details, 4)
    })),
    skills: list(d.skills),
    certifications: list(d.certifications_and_licenses),
    activities: list(d.volunteer_and_activities),
    follow_up_notes: text(d.follow_up_notes, 1500)
  };
}

// --- Document pieces ---------------------------------------------------------

const run = (t, o = {}) => new TextRun({ text: t, font: FONT, size: 21, ...o });

function sectionHeading(title) {
  return new Paragraph({
    spacing: { before: 220, after: 80 },
    keepNext: true,
    border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: '444444', space: 2 } },
    children: [run(title.toUpperCase(), { bold: true, size: 22, color: '1F2937' })]
  });
}

// Page is 8.5in wide with 0.83in side margins, which leaves 9840 units of text width.
const TEXT_WIDTH = 9840;

// A line with something on the left and a date on the right edge of the page.
function leftRightLine(left, right, opts = {}) {
  const children = [run(left, { bold: !!opts.bold })];
  if (right) children.push(run(`\t${right}`));
  return new Paragraph({
    spacing: { before: opts.before || 0, after: 20 },
    keepNext: true,
    tabStops: [{ type: TabStopType.RIGHT, position: TEXT_WIDTH }],
    children
  });
}

const bullet = (t) =>
  new Paragraph({
    numbering: { reference: 'resume-bullets', level: 0 },
    spacing: { after: 30 },
    children: [run(t)]
  });

const plain = (t, o = {}) => new Paragraph({ spacing: { after: 40 }, children: [run(t, o)] });

function dateRange(start, end) {
  if (start && end) return `${start} – ${end}`;
  return start || end || '';
}

function joinParts(parts) {
  return parts.filter(Boolean).join(', ');
}

function workSection(jobs) {
  const out = [sectionHeading('Work Experience')];
  jobs.forEach((j, i) => {
    const title = j.job_title || j.employer || 'Position';
    out.push(leftRightLine(title, dateRange(j.start_date, j.end_date), { bold: true, before: i === 0 ? 0 : 120 }));
    const employerLine = joinParts([j.job_title ? j.employer : '', j.location]);
    if (employerLine) out.push(plain(employerLine, { italics: true }));
    j.bullets.forEach((b) => out.push(bullet(b)));
  });
  return out;
}

function educationSection(schools) {
  const out = [sectionHeading('Education')];
  schools.forEach((e, i) => {
    out.push(leftRightLine(e.school || e.program || 'School', e.graduation, { bold: true, before: i === 0 ? 0 : 100 }));
    const sub = joinParts([e.school ? e.program : '', e.location]);
    if (sub) out.push(plain(sub, { italics: true }));
    e.details.forEach((d) => out.push(bullet(d)));
  });
  return out;
}

function listSection(title, items, asLine) {
  const out = [sectionHeading(title)];
  if (asLine) out.push(plain(items.join('  •  ')));
  else items.forEach((i) => out.push(bullet(i)));
  return out;
}

/**
 * Builds the resume and returns it as a Buffer (a .docx file).
 * Throws if there is nothing usable to put in the document.
 */
async function buildResumeDocx(rawData) {
  const d = normalizeResumeData(rawData);
  if (!d.name) throw new Error('A resume needs at least a name.');

  const children = [];

  children.push(
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { after: 40 },
      children: [run(d.name, { bold: true, size: 40, color: '111827' })]
    })
  );
  const contact = [d.city_state, d.phone, d.email].filter(Boolean).join('   |   ');
  if (contact) {
    children.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 60 }, children: [run(contact)] }));
  }

  // "Anything" or "not sure" isn't an objective worth printing; Mark can add one on the callback.
  const vague = /^(any|anything|whatever|open|not sure|don'?t know|no preference|something)\b/i.test(d.target_job);
  if (d.target_job && !vague) {
    children.push(sectionHeading('Objective'));
    children.push(plain(`Seeking a ${d.target_job} position.`));
  }

  const hasWork = d.work_history.length > 0;
  const hasEducation = d.education.length > 0;

  // Chronological resume: experience first. With no work history yet (common for
  // entry-level job seekers), lead with education and activities instead.
  if (hasWork) children.push(...workSection(d.work_history));
  if (hasEducation) children.push(...educationSection(d.education));
  if (!hasWork && d.activities.length) children.push(...listSection('Volunteer Work and Activities', d.activities, false));
  if (d.skills.length) children.push(...listSection('Skills', d.skills, true));
  if (d.certifications.length) children.push(...listSection('Certifications and Licenses', d.certifications, false));
  if (hasWork && d.activities.length) children.push(...listSection('Volunteer Work and Activities', d.activities, false));

  const doc = new Document({
    creator: 'MB Services phone assistant',
    title: `Resume - ${d.name}`,
    styles: { default: { document: { run: { font: FONT, size: 21 } } } },
    numbering: {
      config: [
        {
          reference: 'resume-bullets',
          levels: [
            {
              level: 0,
              format: LevelFormat.BULLET,
              text: '•',
              alignment: AlignmentType.LEFT,
              style: { paragraph: { indent: { left: 360, hanging: 240 } } }
            }
          ]
        }
      ]
    },
    sections: [
      {
        properties: {
          page: {
            size: { width: 12240, height: 15840 },
            margin: { top: 1000, bottom: 1000, left: 1200, right: 1200 }
          }
        },
        children
      }
    ]
  });

  return Packer.toBuffer(doc);
}

module.exports = { buildResumeDocx, normalizeResumeData };
