import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import JSZip from 'jszip';

const root = process.cwd();
const outDir = path.join(root, 'jobs', 'generated');
const hubDir = path.join(root, 'jobs', 'hub-export');
const formulaDir = path.join(hubDir, 'formulas');
fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(hubDir, { recursive: true });
fs.mkdirSync(formulaDir, { recursive: true });

const INPUT_BG = '#EAF3FF';
const OUTPUT_BG = '#EAF8EF';
const NOTE_BG = '#F7F7F2';
const FORMULA_BG = '#FFF7D6';

const workflows = [
  {
    id: 'product-launch-brief',
    role: 'Product Marketing Manager',
    title: 'Product Launch Brief',
    description: 'Turns product notes, target segment context, and launch constraints into a go-to-market launch brief.',
    persona: 'You are a senior product marketing manager in a Helsinki B2B SaaS scaleup. You think in customer pain, launch risk, positioning, proof, sales enablement, and measurable adoption.',
    inputs: [
      ['product_notes', 'Raw product or feature notes from Product'],
      ['target_segment', 'ICP, market, persona, or customer segment context'],
      ['launch_constraints', 'Dates, channels, legal limits, pricing, localization, dependencies'],
    ],
    steps: [
      ['positioning', 'Create positioning, buyer pain, promise, proof points, and objections.'],
      ['launch_plan', 'Create launch phases, channel plan, owner map, and risk controls.'],
    ],
    output: ['launch_brief', 'A ready-to-share product launch brief for leadership, sales, marketing, and customer teams.'],
  },
  {
    id: 'lifecycle-adoption-campaign',
    role: 'Lifecycle Marketing Manager',
    title: 'Lifecycle Adoption Campaign',
    description: 'Builds onboarding and feature-adoption campaigns from product usage signals and customer segments.',
    persona: 'You are a lifecycle marketer responsible for activation, retention, and feature adoption. You write precise journey logic and practical messages, not vague marketing copy.',
    inputs: [
      ['usage_signals', 'Activation, drop-off, adoption, retention, or product analytics notes'],
      ['customer_segment', 'Customer segment, lifecycle stage, role, or plan tier'],
      ['feature_value', 'Feature value proposition, proof, limitations, and support material'],
    ],
    steps: [
      ['journey_diagnosis', 'Diagnose friction, intent, timing, and behavior triggers.'],
      ['message_sequence', 'Draft segmented email/in-app/support touchpoints with clear CTAs.'],
    ],
    output: ['campaign_playbook', 'Lifecycle campaign plan with segments, triggers, messages, metrics, and experiment notes.'],
  },
  {
    id: 'paid-growth-diagnosis',
    role: 'Performance Marketing Manager',
    title: 'Paid Growth Diagnosis',
    description: 'Analyzes paid-channel results and creates a prioritized optimization plan.',
    persona: 'You are a performance marketing manager who owns CAC, conversion quality, tracking integrity, budget pacing, and learning velocity across paid channels.',
    inputs: [
      ['channel_results', 'Spend, impressions, clicks, conversions, CAC, ROAS, lead quality, or campaign exports'],
      ['tracking_notes', 'GA4, pixels, UTMs, consent mode, CRM attribution, or known tracking issues'],
      ['business_goal', 'Pipeline, revenue, signups, trials, bookings, or brand goal'],
    ],
    steps: [
      ['data_quality_audit', 'Identify tracking gaps, metric conflicts, and misleading signals.'],
      ['optimization_hypotheses', 'Prioritize budget, creative, audience, landing page, and tracking experiments.'],
    ],
    output: ['paid_growth_plan', 'A prioritized performance marketing action plan with expected impact and measurement setup.'],
  },
  {
    id: 'press-story-brief',
    role: 'Communications Lead',
    title: 'Press Story Brief',
    description: 'Converts company updates and stakeholder notes into a press-ready story angle and media brief.',
    persona: 'You are a communications lead for a Finnish startup ecosystem organization. You care about clarity, public relevance, proof, journalist usefulness, and reputation risk.',
    inputs: [
      ['company_update', 'Announcement, milestone, event, funding, customer proof, or ecosystem update'],
      ['audience_context', 'Target journalists, community, partners, founders, investors, or public-sector stakeholders'],
      ['sensitive_context', 'Risks, claims to avoid, approvals needed, legal/comms constraints'],
    ],
    steps: [
      ['story_angle', 'Find the strongest public-interest angle, proof, quote themes, and narrative frame.'],
      ['media_package', 'Draft pitch, headline options, FAQ, quote prompts, and approval checklist.'],
    ],
    output: ['press_brief', 'A concise press and communications brief ready for internal review.'],
  },
  {
    id: 'account-prospecting-plan',
    role: 'Account Executive',
    title: 'Account Prospecting Plan',
    description: 'Creates account research, hypotheses, outreach angles, and discovery questions for target accounts.',
    persona: 'You are a consultative B2B account executive selling to Finnish and Nordic business buyers. You build relevance before outreach and connect product value to business pain.',
    inputs: [
      ['target_accounts', 'Account list, company notes, industry, size, known contacts, or CRM export'],
      ['offer_context', 'Product, pricing, differentiators, customer proof, and buying trigger'],
      ['market_signal', 'News, hiring, funding, regulation, expansion, or operational pain signals'],
    ],
    steps: [
      ['account_hypotheses', 'Map likely pains, buying committee, timing, and relevance for each account.'],
      ['outreach_assets', 'Write tailored email/LinkedIn/call angles and discovery questions.'],
    ],
    output: ['prospecting_plan', 'Prioritized account plan with outreach scripts, qualification criteria, and next actions.'],
  },
  {
    id: 'partner-opportunity-scorecard',
    role: 'Partnerships Manager',
    title: 'Partner Opportunity Scorecard',
    description: 'Evaluates partner candidates and recommends the best partnership motion.',
    persona: 'You are a partnerships manager in a scaleup. You evaluate partner fit through shared customer value, distribution leverage, implementation cost, commercial upside, and strategic risk.',
    inputs: [
      ['partner_candidates', 'Potential partners, profiles, audience, reach, capabilities, and existing relationship notes'],
      ['joint_value', 'What each side could offer customers, sales teams, or ecosystem participants'],
      ['constraints', 'Legal, brand, technical, timeline, budget, and internal capacity constraints'],
    ],
    steps: [
      ['fit_scoring', 'Score partner fit, customer value, feasibility, risk, and expected commercial upside.'],
      ['partnership_motion', 'Recommend co-marketing, referral, reseller, integration, event, or strategic alliance motion.'],
    ],
    output: ['partner_scorecard', 'A decision-ready partner scorecard with recommended next steps and owner map.'],
  },
  {
    id: 'customer-onboarding-plan',
    role: 'Customer Success Manager',
    title: 'Customer Onboarding Plan',
    description: 'Turns sales handoff and customer goals into a structured onboarding and success plan.',
    persona: 'You are a customer success manager responsible for customer outcomes, adoption, time-to-value, stakeholder alignment, and renewal health.',
    inputs: [
      ['sales_handoff', 'Deal notes, promised outcomes, objections, stakeholders, plan, scope, and risks'],
      ['customer_goals', 'Customer business goals, workflows, success criteria, deadlines, and internal champions'],
      ['implementation_constraints', 'Data, integration, training, permissions, timeline, and support constraints'],
    ],
    steps: [
      ['success_plan', 'Define milestones, owners, success metrics, risks, and first-value path.'],
      ['enablement_plan', 'Create training, communication cadence, admin checklist, and adoption checkpoints.'],
    ],
    output: ['onboarding_plan', 'Customer onboarding plan ready for kickoff and shared tracking.'],
  },
  {
    id: 'renewal-risk-review',
    role: 'Renewals Manager',
    title: 'Renewal Risk Review',
    description: 'Diagnoses renewal risk from customer signals and creates a save/expand plan.',
    persona: 'You are a renewals manager who protects revenue by reading weak signals early, aligning stakeholders, and turning vague risk into concrete actions.',
    inputs: [
      ['account_health', 'Usage, support tickets, NPS, stakeholder changes, invoices, adoption, and meeting notes'],
      ['contract_context', 'Renewal date, contract value, terms, procurement path, expansion history'],
      ['customer_feedback', 'Customer complaints, desired outcomes, blockers, or executive sentiment'],
    ],
    steps: [
      ['risk_diagnosis', 'Classify risk type, severity, evidence, missing information, and likely root causes.'],
      ['save_plan', 'Create action plan for stakeholder engagement, value proof, concessions, and timeline.'],
    ],
    output: ['renewal_brief', 'Renewal risk brief with recommended action plan and forecast confidence.'],
  },
  {
    id: 'support-issue-to-product-insight',
    role: 'Customer Support Manager',
    title: 'Support Issue to Product Insight',
    description: 'Clusters support issues into product, documentation, process, and training improvements.',
    persona: 'You are a support operations lead. You turn noisy tickets into clear patterns, root causes, and practical improvements for product, docs, and customer teams.',
    inputs: [
      ['ticket_samples', 'Support tickets, escalation notes, chat logs, call summaries, or tags'],
      ['customer_context', 'Segments, plan tiers, product areas, geography, or onboarding stage'],
      ['known_changes', 'Recent releases, incidents, policy changes, documentation updates, or staffing context'],
    ],
    steps: [
      ['issue_clustering', 'Cluster issues by root cause, customer impact, frequency, and ownership.'],
      ['improvement_backlog', 'Create prioritized improvements across product, docs, process, and training.'],
    ],
    output: ['support_insights_report', 'A product-ready support insights report with evidence and recommended actions.'],
  },
  {
    id: 'weekly-business-operations-review',
    role: 'Business Operations Manager',
    title: 'Weekly Business Operations Review',
    description: 'Converts weekly team inputs into KPI status, blockers, decisions, and operating priorities.',
    persona: 'You are a business operations manager supporting founders and functional leads. You create clarity from ambiguity and keep teams accountable without adding bureaucracy.',
    inputs: [
      ['team_updates', 'Updates from product, sales, clinical, finance, ops, marketing, or customer teams'],
      ['kpi_snapshot', 'Current KPIs, targets, previous week values, and trend notes'],
      ['open_blockers', 'Risks, dependencies, stuck decisions, resource gaps, and deadlines'],
    ],
    steps: [
      ['operating_diagnosis', 'Identify on-track/off-track areas, blockers, decision needs, and accountability gaps.'],
      ['priority_reset', 'Create next-week priorities, owners, success measures, and escalation notes.'],
    ],
    output: ['weekly_ops_review', 'Leadership-ready weekly operations review with decisions, owners, and metrics.'],
  },
  {
    id: 'finance-forecast-variance-brief',
    role: 'Finance & Operations Manager',
    title: 'Finance Forecast Variance Brief',
    description: 'Explains forecast variance and recommends finance/operations actions.',
    persona: 'You are a finance and operations manager in a B2B SaaS scaleup. You connect numbers to business drivers and explain finance clearly to non-finance leaders.',
    inputs: [
      ['actuals', 'Revenue, spend, cash, invoices, payroll, vendor, or monthly close data'],
      ['forecast', 'Budget, forecast, scenario model, board plan, or prior-month expectations'],
      ['business_context', 'Hiring, deals, churn, vendor changes, fundraising, pricing, or operational notes'],
    ],
    steps: [
      ['variance_analysis', 'Calculate and explain major variances, drivers, confidence, and data gaps.'],
      ['management_actions', 'Recommend cash, spend, reporting, process, or stakeholder actions.'],
    ],
    output: ['finance_brief', 'Executive-ready finance variance brief with drivers, risks, and next actions.'],
  },
  {
    id: 'supplier-negotiation-prep',
    role: 'Operations Manager',
    title: 'Supplier Negotiation Prep',
    description: 'Prepares supplier or contract manufacturer negotiations from cost, quality, and supply data.',
    persona: 'You are an operations manager scaling a food or consumer product startup. You negotiate with a commercial mindset while protecting quality, continuity, and launch timelines.',
    inputs: [
      ['supplier_data', 'Supplier prices, terms, volumes, quality metrics, capacity, incidents, and alternatives'],
      ['business_needs', 'Product roadmap, launch timing, margin targets, supply risk, and customer commitments'],
      ['relationship_context', 'History, open issues, leverage, dependencies, and negotiation constraints'],
    ],
    steps: [
      ['negotiation_levers', 'Identify leverage, tradeoffs, risks, must-haves, and fallback options.'],
      ['talk_track', 'Draft negotiation agenda, ask list, concessions, data points, and follow-up plan.'],
    ],
    output: ['negotiation_brief', 'Supplier negotiation brief with objectives, arguments, tradeoffs, and next steps.'],
  },
  {
    id: 'new-product-operations-launch',
    role: 'Operations Project Lead',
    title: 'New Product Operations Launch',
    description: 'Builds the operations launch plan for a new product line or market rollout.',
    persona: 'You are an operations project lead coordinating product, sales, finance, supply chain, quality, storage, and logistics so a launch happens on time.',
    inputs: [
      ['product_launch_scope', 'Product, SKU, market, dates, volume assumptions, and launch requirements'],
      ['supply_chain_status', 'Production, procurement, storage, logistics, QA, and partner readiness'],
      ['cross_functional_notes', 'Sales, finance, product, marketing, and customer requirements or blockers'],
    ],
    steps: [
      ['readiness_audit', 'Assess readiness, risks, dependencies, critical path, and missing owners.'],
      ['launch_runbook', 'Create timeline, RACI, milestone checks, escalation paths, and contingency actions.'],
    ],
    output: ['ops_launch_plan', 'Operations launch runbook for the new product or market rollout.'],
  },
  {
    id: 'event-operations-runbook',
    role: 'Event Operations Manager',
    title: 'Event Operations Runbook',
    description: 'Turns event plans into a venue, vendor, safety, staffing, and execution runbook.',
    persona: 'You are an event operations manager running startup ecosystem events. You think in floor plans, schedules, vendor dependencies, safety, attendee flow, and day-of execution.',
    inputs: [
      ['event_brief', 'Event goals, audience, venue, date, format, expected attendance, and program'],
      ['vendor_notes', 'Production, catering, AV, security, venue, volunteer, and construction team notes'],
      ['constraints', 'Budget, safety, accessibility, permits, deadlines, and stakeholder requirements'],
    ],
    steps: [
      ['operational_plan', 'Define venue zones, timeline, staffing, vendor responsibilities, and risk controls.'],
      ['day_of_checklist', 'Create day-of run sheet, escalation contacts, setup checklist, and teardown plan.'],
    ],
    output: ['event_runbook', 'Complete event operations runbook ready for team and vendor alignment.'],
  },
  {
    id: 'commercial-contract-review',
    role: 'Legal Counsel',
    title: 'Commercial Contract Review',
    description: 'Reviews commercial contract context and produces a practical negotiation memo.',
    persona: 'You are an in-house legal counsel for a fast-growing SaaS company. You enable revenue while managing privacy, liability, procurement, security, and operational risk pragmatically.',
    inputs: [
      ['contract_text', 'Contract, MSA, order form, DPA, security addendum, or counterparty redlines'],
      ['deal_context', 'Customer, value, urgency, sales stage, non-negotiables, and approval path'],
      ['company_policy', 'Fallback positions, risk thresholds, standard terms, privacy/security policy'],
    ],
    steps: [
      ['risk_matrix', 'Identify issues by severity, business impact, fallback position, and owner.'],
      ['negotiation_memo', 'Draft recommended positions, suggested language, and sales guidance.'],
    ],
    output: ['contract_review_memo', 'Commercial legal review memo for sales, finance, and leadership.'],
  },
  {
    id: 'gdpr-product-risk-check',
    role: 'Privacy Counsel',
    title: 'GDPR Product Risk Check',
    description: 'Evaluates a product or data-use proposal for GDPR/privacy risks and mitigations.',
    persona: 'You are privacy counsel advising a SaaS or AI product team. You translate GDPR principles into product decisions, documentation, and practical mitigations.',
    inputs: [
      ['data_use_case', 'Feature, data processing purpose, user flow, AI use, analytics, or integration proposal'],
      ['data_categories', 'Personal data, sensitive data, sources, recipients, retention, geography'],
      ['control_context', 'Existing DPA, DPIA, consent, legitimate interest, security, vendor, or policy controls'],
    ],
    steps: [
      ['privacy_assessment', 'Assess lawful basis, minimization, transparency, rights, retention, transfer, and vendor risk.'],
      ['mitigation_plan', 'Define required controls, documentation, product changes, and approval needs.'],
    ],
    output: ['privacy_risk_memo', 'GDPR/privacy risk memo with recommended mitigations and next approvals.'],
  },
  {
    id: 'talent-search-brief',
    role: 'Talent Acquisition Partner',
    title: 'Talent Search Brief',
    description: 'Creates a recruitment search strategy from hiring-manager notes and market constraints.',
    persona: 'You are a talent acquisition partner in a Finnish scaleup. You align hiring managers, define realistic candidate profiles, and create sourcing strategies that protect candidate experience.',
    inputs: [
      ['hiring_manager_notes', 'Role need, team context, must-haves, nice-to-haves, seniority, and interview notes'],
      ['market_context', 'Talent pool, compensation, location, language, remote policy, competitor companies'],
      ['company_pitch', 'Mission, culture, growth story, benefits, equity, team, and candidate selling points'],
    ],
    steps: [
      ['candidate_profile', 'Clarify must-haves, tradeoffs, scorecard, disqualifiers, and calibration questions.'],
      ['sourcing_strategy', 'Build target-company list, search strings, outreach angles, and pipeline plan.'],
    ],
    output: ['search_brief', 'Recruiting search brief for hiring manager alignment and sourcing execution.'],
  },
  {
    id: 'candidate-interview-pack',
    role: 'Talent Acquisition Manager',
    title: 'Candidate Interview Pack',
    description: 'Generates a structured interview plan and candidate evaluation pack.',
    persona: 'You are a talent acquisition manager responsible for fair, structured, high-signal interviews and a strong candidate experience.',
    inputs: [
      ['role_scorecard', 'Competencies, must-haves, role outcomes, seniority, and hiring criteria'],
      ['candidate_profile', 'CV notes, LinkedIn summary, portfolio, screening notes, and concerns'],
      ['interview_panel', 'Interviewers, stages, time limits, decision roles, and process constraints'],
    ],
    steps: [
      ['interview_design', 'Map competencies to stages, questions, exercises, and evidence standards.'],
      ['evaluation_pack', 'Create interviewer brief, candidate context, rubrics, and debrief prompts.'],
    ],
    output: ['interview_pack', 'Structured interview pack ready to share with the hiring panel.'],
  },
  {
    id: 'employee-onboarding-plan',
    role: 'People Operations Coordinator',
    title: 'Employee Onboarding Plan',
    description: 'Turns new-hire details into a complete onboarding, systems, and manager checklist.',
    persona: 'You are a people operations coordinator creating a smooth employee journey while keeping HR, IT, payroll, manager, and team tasks coordinated.',
    inputs: [
      ['new_hire_details', 'Role, start date, manager, location, contract type, equipment, and access needs'],
      ['team_context', 'Team rituals, first projects, stakeholders, buddy, learning resources'],
      ['policy_requirements', 'Payroll, benefits, compliance, security, handbook, and country-specific HR requirements'],
    ],
    steps: [
      ['onboarding_map', 'Build pre-start, day-one, week-one, and month-one plan with owners.'],
      ['risk_checklist', 'Identify missing access, documentation, payroll, manager prep, and compliance risks.'],
    ],
    output: ['onboarding_checklist', 'Complete onboarding checklist and first-month plan.'],
  },
  {
    id: 'employer-brand-content-plan',
    role: 'Employer Branding Specialist',
    title: 'Employer Brand Content Plan',
    description: 'Creates candidate-facing content themes and campaigns from hiring goals and employee stories.',
    persona: 'You are an employer branding specialist who turns real employee experience into credible content for priority candidate audiences.',
    inputs: [
      ['hiring_priorities', 'Open roles, target talent segments, hiring goals, and hard-to-fill positions'],
      ['employee_stories', 'Employee quotes, projects, culture notes, leadership themes, and proof points'],
      ['channel_constraints', 'LinkedIn, events, careers page, newsletter, budget, timing, and approval process'],
    ],
    steps: [
      ['candidate_message', 'Define audience pain, employer value proposition, proof, and content angles.'],
      ['content_calendar', 'Create posts, story formats, event ideas, owner map, and measurement plan.'],
    ],
    output: ['employer_brand_plan', 'Employer brand content plan ready for talent and marketing collaboration.'],
  },
  {
    id: 'market-entry-analysis',
    role: 'Business Development Lead',
    title: 'Market Entry Analysis',
    description: 'Turns market research and internal constraints into an entry recommendation.',
    persona: 'You are a business development lead evaluating expansion for a startup. You combine market signal, sales reality, partner leverage, operational readiness, and risk.',
    inputs: [
      ['market_research', 'Market size, competitors, regulation, buyer segments, pricing, and local norms'],
      ['internal_capabilities', 'Product readiness, sales capacity, support, legal, operations, and budget'],
      ['entry_options', 'Direct sales, partner, pilot, marketplace, event-led, or phased entry options'],
    ],
    steps: [
      ['market_fit', 'Assess attractiveness, urgency, buyer access, competitive pressure, and constraints.'],
      ['entry_recommendation', 'Recommend entry motion, milestones, validation tests, and no-go risks.'],
    ],
    output: ['market_entry_brief', 'Market entry brief with recommendation, assumptions, and first 90-day plan.'],
  },
  {
    id: 'board-investor-update',
    role: 'Chief of Staff / Founder Operations',
    title: 'Board and Investor Update',
    description: 'Turns operating notes and metrics into a structured investor or board update.',
    persona: 'You are a chief of staff to founders. You communicate progress, risks, asks, and decisions with precision, candor, and executive-level structure.',
    inputs: [
      ['metrics_snapshot', 'Revenue, pipeline, churn, burn, runway, product, hiring, and customer metrics'],
      ['operating_notes', 'Wins, misses, blockers, strategic decisions, team updates, and customer stories'],
      ['investor_context', 'Audience, previous commitments, sensitive topics, asks, and desired decisions'],
    ],
    steps: [
      ['narrative_synthesis', 'Find the honest narrative: what changed, why it matters, and what needs attention.'],
      ['ask_and_decisions', 'Define investor asks, board decisions, risks, and follow-up owners.'],
    ],
    output: ['investor_update', 'Board/investor update draft with metrics, narrative, risks, and asks.'],
  },
  {
    id: 'customer-case-study',
    role: 'Customer Marketing Manager',
    title: 'Customer Case Study',
    description: 'Creates a customer story from interview notes, outcomes, and approval constraints.',
    persona: 'You are a customer marketing manager. You write credible customer proof that sales can use without exaggerating claims or creating approval risk.',
    inputs: [
      ['customer_interview', 'Interview transcript, quotes, before/after story, pains, and implementation details'],
      ['outcome_data', 'Metrics, qualitative wins, ROI, adoption, time saved, revenue, or risk reduction'],
      ['approval_constraints', 'Customer brand rules, legal approvals, sensitive claims, and anonymization needs'],
    ],
    steps: [
      ['story_structure', 'Extract problem, solution, implementation, results, quotes, and proof hierarchy.'],
      ['sales_assets', 'Create case study draft, short proof bullets, and approval-safe claim list.'],
    ],
    output: ['case_study_pack', 'Customer case study and reusable sales proof package.'],
  },
  {
    id: 'compliance-questionnaire-response',
    role: 'GRC / Compliance Specialist',
    title: 'Compliance Questionnaire Response',
    description: 'Drafts accurate responses to customer security, privacy, and compliance questionnaires.',
    persona: 'You are a GRC specialist supporting enterprise procurement. You answer clearly, avoid unsupported claims, and route unknowns to the right owners.',
    inputs: [
      ['questionnaire', 'Customer security, privacy, legal, vendor, or procurement questionnaire'],
      ['policy_evidence', 'Security policies, certifications, subprocessors, DPAs, controls, and audit evidence'],
      ['unknowns', 'Questions needing product, security, legal, finance, or leadership confirmation'],
    ],
    steps: [
      ['answer_mapping', 'Map each question to evidence, answer confidence, owner, and gap.'],
      ['risk_flags', 'Flag unsupported claims, risky terms, missing evidence, and follow-up needs.'],
    ],
    output: ['questionnaire_response', 'Draft questionnaire response with confidence notes and internal follow-ups.'],
  },
];

function cell(source, options = {}) {
  return {
    source,
    sourceType: source.startsWith('=') || source.startsWith("'") ? 'formula' : 'raw',
    sourceVersion: 1,
    version: 1,
    wrapText: true,
    align: options.align || 'left',
    bold: options.bold === true,
    italic: options.italic === true,
    backgroundColor: options.backgroundColor || '',
    fontSize: options.fontSize || 14,
    fontFamily: 'default',
    format: 'text',
    decimalPlaces: null,
    borders: { top: false, right: false, bottom: false, left: false },
  };
}

function promptFormula(workflow, instruction, refs) {
  const refText = refs.map((ref) => `@${ref}`).join('\\n');
  return `'Persona:\\n${workflow.persona}\\n\\nTask:\\n${instruction}\\n\\nUse the source data below. Be specific, structured, and operational. Name assumptions and missing data.\\n\\n${refText}`;
}

function createWorkflowSheet(workflow, index) {
  const cells = {};
  const named = {};
  const safeId = workflow.id.replace(/[^A-Za-z0-9_]+/g, '_');
  let row = 1;
  const add = (col, source, options = {}, name = '') => {
    const address = `${col}${row}`;
    cells[address] = cell(source, options);
    if (name) named[name] = { sheetId: workflow.id, cellId: address };
    return address;
  };

  add('A', workflow.title, { bold: true, fontSize: 18, backgroundColor: NOTE_BG });
  add('B', `${workflow.role}: ${workflow.description}`, { backgroundColor: NOTE_BG });
  row += 2;
  add('A', 'Inputs', { bold: true, backgroundColor: INPUT_BG });
  add('B', 'Paste or connect source data from colleagues, CRM, docs, tickets, contracts, analytics, or meeting notes.', { backgroundColor: INPUT_BG });
  row += 1;
  workflow.inputs.forEach(([name, description], inputIndex) => {
    add('A', name, { bold: true, backgroundColor: INPUT_BG });
    add('B', description, { backgroundColor: INPUT_BG }, `${safeId}_${name}`);
    add('C', `Paste ${description.toLowerCase()} here.`, { backgroundColor: INPUT_BG }, `${safeId}_${name}_data`);
    row += 1;
  });
  row += 1;
  add('A', 'Persona', { bold: true, backgroundColor: NOTE_BG });
  add('B', workflow.persona, { backgroundColor: NOTE_BG }, `${safeId}_persona`);
  row += 2;

  const inputDataNames = workflow.inputs.map(([name]) => `${safeId}_${name}_data`);
  const stepNames = [];
  workflow.steps.forEach(([name, instruction], stepIndex) => {
    const refs = stepIndex === 0 ? inputDataNames : [...inputDataNames, ...stepNames];
    add('A', `Step ${stepIndex + 1}: ${name}`, { bold: true, backgroundColor: FORMULA_BG });
    add('B', instruction, { backgroundColor: FORMULA_BG });
    add('C', promptFormula(workflow, instruction, refs), { backgroundColor: FORMULA_BG }, `${safeId}_${name}`);
    stepNames.push(`${safeId}_${name}`);
    row += 2;
  });

  const [outputName, outputDescription] = workflow.output;
  add('A', `Output: ${outputName}`, { bold: true, backgroundColor: OUTPUT_BG });
  add('B', outputDescription, { backgroundColor: OUTPUT_BG });
  const outputInstruction = `Create the final deliverable named "${workflow.title}". It must include: executive summary, source-data assumptions, analysis, recommended actions, owner map, timeline, risks, and ready-to-copy text/templates where relevant.`;
  add('C', promptFormula(workflow, outputInstruction, [...inputDataNames, ...stepNames]), { backgroundColor: OUTPUT_BG }, `${safeId}_${outputName}`);

  return {
    id: workflow.id,
    name: `${String(index + 1).padStart(2, '0')} ${workflow.title}`.slice(0, 31),
    type: 'sheet',
    entry: {
      cells,
      columnWidths: { A: 220, B: 420, C: 760 },
      rowHeights: {},
      reportContent: '',
    },
    named,
  };
}

const tabs = [{ id: 'index', name: 'Index', type: 'sheet' }];
const sheets = {
  index: {
    cells: {
      A1: cell('Knowledge Worker Workflow Library', { bold: true, fontSize: 18, backgroundColor: NOTE_BG }),
      B1: cell('Copy-ready AI workflows derived from Finland startup knowledge-worker job descriptions. Blue cells are inputs; green cells are final outputs; yellow cells are intermediate AI computations.', { backgroundColor: NOTE_BG }),
      A3: cell('Workflow', { bold: true, backgroundColor: NOTE_BG }),
      B3: cell('Role', { bold: true, backgroundColor: NOTE_BG }),
      C3: cell('Description', { bold: true, backgroundColor: NOTE_BG }),
    },
    columnWidths: { A: 300, B: 260, C: 720 },
    rowHeights: {},
    reportContent: '',
  },
};
const namedCells = {};

workflows.forEach((workflow, index) => {
  const row = index + 4;
  sheets.index.cells[`A${row}`] = cell(workflow.title);
  sheets.index.cells[`B${row}`] = cell(workflow.role);
  sheets.index.cells[`C${row}`] = cell(workflow.description);
  const sheet = createWorkflowSheet(workflow, index);
  tabs.push({ id: sheet.id, name: sheet.name, type: 'sheet' });
  sheets[sheet.id] = sheet.entry;
  Object.assign(namedCells, sheet.named);
});

const workbook = {
  version: 1,
  tabs,
  activeTabId: 'index',
  aiMode: 'manual',
  namedCells,
  sheets,
  dependencyGraph: {},
  caches: {},
  globals: {},
};

const workbookPath = path.join(outDir, 'knowledge-worker-workflows.workbook.json');
fs.writeFileSync(workbookPath, JSON.stringify(workbook, null, 2));

const catalogLines = [
  '# Knowledge Worker Workflow Catalog',
  '',
  'Each workflow is also exported as a MetaCells-style sheet and as a virtual formula package.',
  '',
  '| Workflow | Role | Description |',
  '| --- | --- | --- |',
  ...workflows.map((workflow) => `| ${workflow.title} | ${workflow.role} | ${workflow.description} |`),
  '',
];
fs.writeFileSync(path.join(outDir, 'knowledge-worker-workflow-catalog.md'), catalogLines.join('\n'));

function formulaPackage(workflow) {
  const inputs = workflow.inputs.map(([name, description]) => ({
    id: name,
    name,
    type: 'text',
    description,
  }));
  const output = {
    id: workflow.output[0],
    name: workflow.output[0],
    type: 'markdown',
    description: workflow.output[1],
  };
  return {
    manifest: {
      format: 'metacells-virtual-formula-package',
      version: 1,
      id: workflow.id,
      packageVersion: 1,
      title: workflow.title,
      exportedAt: new Date().toISOString(),
      description: workflow.description,
      tags: ['knowledge-worker', 'workflow', 'finland', workflow.role.toLowerCase().replace(/[^a-z0-9]+/g, '-')],
    },
    definition: {
      id: workflow.id,
      name: workflow.id.replace(/-/g, '_').toUpperCase(),
      title: workflow.title,
      version: 1,
      description: `${workflow.description} Persona: ${workflow.persona}`,
      inputs,
      outputs: [output],
      capabilities: [{ id: 'ai-prompting', name: 'AI prompting', description: 'Uses persona-rich prompts to synthesize business deliverables.' }],
      defaults: {
        persona: workflow.persona,
        promptPattern: 'Persona + source inputs + intermediate synthesis + final deliverable',
      },
      executionGraph: {
        version: 1,
        nodes: [
          { id: 'collect-inputs', kind: 'input', label: 'Collect source data', dependsOn: [], config: { inputs: inputs.map((item) => item.id) } },
          ...workflow.steps.map(([name, instruction], index) => ({
            id: name,
            kind: 'ai-prompt',
            label: instruction,
            dependsOn: index === 0 ? ['collect-inputs'] : [workflow.steps[index - 1][0]],
            config: { persona: workflow.persona, instruction },
          })),
          {
            id: 'final-output',
            kind: 'ai-prompt',
            label: workflow.output[1],
            dependsOn: [workflow.steps[workflow.steps.length - 1][0]],
            config: {
              persona: workflow.persona,
              instruction: `Create final deliverable: ${workflow.title}. Include assumptions, analysis, actions, owners, timeline, risks, and copy-ready sections.`,
              output: output.id,
            },
          },
        ],
      },
    },
    metadata: {
      authorName: 'MetaCells',
      sourceWorkbookId: 'knowledge-worker-workflows',
      sourceSheetId: workflow.id,
    },
  };
}

const packages = workflows.map(formulaPackage);
for (const pkg of packages) {
  const jsonPath = path.join(formulaDir, `${pkg.manifest.id}.virtual-formula.package.json`);
  fs.writeFileSync(jsonPath, JSON.stringify(pkg, null, 2));
  const zip = new JSZip();
  zip.file('manifest.json', JSON.stringify({
    format: 'metacells-hub-package',
    kind: 'virtual-formula',
    version: 1,
    title: pkg.manifest.title,
    description: pkg.manifest.description,
    tags: pkg.manifest.tags,
    packageId: pkg.manifest.id,
    packageVersion: 1,
    exportedAt: pkg.manifest.exportedAt,
  }, null, 2));
  zip.file('virtual-formula.package.json', JSON.stringify(pkg, null, 2));
  const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  fs.writeFileSync(path.join(formulaDir, `${pkg.manifest.id}.zip`), buffer);
}

const workbookZip = new JSZip();
workbookZip.file('manifest.json', JSON.stringify({
  format: 'metacells-hub-package',
  kind: 'workbook',
  version: 1,
  title: 'Finland Knowledge Worker Workflow Library',
  description: 'Copy-ready AI workflows for non-technical startup knowledge workers in Finland.',
  tags: ['knowledge-worker', 'workflow', 'finland', 'startup', 'business-ops', 'marketing', 'legal', 'people'],
  exportedAt: new Date().toISOString(),
}, null, 2));
workbookZip.file('workbook.json', JSON.stringify(workbook, null, 2));
const workbookBuffer = await workbookZip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
const workbookZipPath = path.join(hubDir, 'finland-knowledge-worker-workflows.workbook.zip');
fs.writeFileSync(workbookZipPath, workbookBuffer);

const manifest = {
  format: 'metacells-local-hub-export',
  exportedAt: new Date().toISOString(),
  workbook: {
    title: 'Finland Knowledge Worker Workflow Library',
    file: path.relative(root, workbookZipPath),
    json: path.relative(root, workbookPath),
    sha256: crypto.createHash('sha256').update(workbookBuffer).digest('hex'),
  },
  formulas: packages.map((pkg) => ({
    id: pkg.manifest.id,
    title: pkg.manifest.title,
    file: `jobs/hub-export/formulas/${pkg.manifest.id}.zip`,
    json: `jobs/hub-export/formulas/${pkg.manifest.id}.virtual-formula.package.json`,
  })),
};
fs.writeFileSync(path.join(hubDir, 'manifest.json'), JSON.stringify(manifest, null, 2));

console.log(`Generated ${workflows.length} workflows`);
console.log(path.relative(root, workbookPath));
console.log(path.relative(root, workbookZipPath));
