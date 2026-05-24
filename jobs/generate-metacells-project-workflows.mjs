import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import JSZip from 'jszip';

const root = process.cwd();
const outDir = path.join(root, 'jobs', 'generated');
const hubDir = path.join(root, 'jobs', 'hub-export', 'metacells-project');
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
    id: 'audience-pain-extractor',
    category: 'marketing',
    role: 'Founder / Product Marketing',
    title: 'Audience Pain Extractor',
    description: 'Turns interviews, DMs, demos, and notes into a precise audience, pain, urgency, and proof brief.',
    persona: 'You are a founder-led product marketer for MetaCells. You read raw customer language, avoid wishful thinking, and extract only pains that show repeated manual work, willingness to try, and clear workflow potential.',
    inputs: [
      ['raw_research_notes', 'Customer interviews, DMs, demo notes, comments, support notes, or founder observations'],
      ['product_context', 'Current MetaCells positioning, product capabilities, constraints, and target use cases'],
      ['signal_criteria', 'What counts as strong evidence: frequency, specificity, urgency, budget, repeated work, and existing workaround'],
    ],
    steps: [
      ['segment_extraction', 'Identify the most specific audience segments, job roles, and operating contexts.'],
      ['pain_evidence_scoring', 'Score each pain by evidence strength, repeatability, urgency, and workflow fit.'],
    ],
    output: ['pain_brief', 'ICP and pain brief with segment, pain statement, evidence, quotes/paraphrases, risks, and next validation step.'],
    why: 'Keeps GTM focused on real repeated work instead of generic AI productivity claims.',
  },
  {
    id: 'workflow-demo-brief',
    category: 'marketing',
    role: 'Growth Content Producer',
    title: 'Workflow Demo Brief',
    description: 'Converts a use case into a short demo script showing inputs, cells running, outputs, and clone/remix CTA.',
    persona: 'You are a MetaCells workflow demo producer. You sell the visible transformation, not the setup. You make demos feel operational, inspectable, and easy to remix.',
    inputs: [
      ['use_case', 'Audience, repeated task, pain, before-state, and desired business outcome'],
      ['product_surface', 'Screenshots, workbook cells, formulas, mobile run flow, Hub package, or available media'],
      ['channel_constraints', 'Platform, length, aspect ratio, tone, CTA, and available assets'],
    ],
    steps: [
      ['demo_arc', 'Define pain, visible workflow motion, output moment, and CTA.'],
      ['shot_plan', 'Write 3-6 screen moments with on-screen text, narration, and expected output.'],
    ],
    output: ['demo_brief', 'Demo content brief with hook, shot list, caption, CTA, and required assets.'],
    why: 'Turns product capability into repeatable content that shows value in seconds.',
  },
  {
    id: 'formula-card-generator',
    category: 'marketing',
    role: 'Educational Content Marketer',
    title: 'Formula Card Generator',
    description: 'Creates an Instagram/TikTok-ready formula or workflow-pattern card from one MetaCells formula idea.',
    persona: 'You are an educational content marketer for spreadsheet users. You explain formulas as practical building blocks and make each post saveable.',
    inputs: [
      ['formula_or_pattern', 'Formula name, workflow pattern, syntax, or example cell setup'],
      ['audience', 'Target reader: Excel user, founder, ops lead, marketer, analyst, or automation builder'],
      ['example_context', 'Concrete work example, input data, output artifact, and common mistake'],
    ],
    steps: [
      ['teaching_angle', 'Choose a hook and explain the practical pain the formula solves.'],
      ['card_copy', 'Write cover text, formula block, example, caption, and save/share CTA.'],
    ],
    output: ['formula_card_pack', 'Post-ready formula card copy with visual notes, caption, and optional carousel slides.'],
    why: 'Builds the education layer around MetaCells as spreadsheet-native AI workflow tooling.',
  },
  {
    id: 'prompt-upgrade-post',
    category: 'marketing',
    role: 'Prompt Education Creator',
    title: 'Weak vs Better Prompt Post',
    description: 'Transforms a vague prompt into an operational prompt with persona, inputs, constraints, output schema, and checks.',
    persona: 'You teach prompting as operational system design. You avoid generic prompt tips and show how better prompts become reusable workflow cells.',
    inputs: [
      ['weak_prompt', 'A realistic vague prompt or manual ChatGPT request'],
      ['task_context', 'Audience, business situation, source data, desired artifact, and quality bar'],
      ['reuse_goal', 'How this prompt should become repeatable inside a workbook or formula'],
    ],
    steps: [
      ['prompt_diagnosis', 'Identify missing role, context, data shape, constraints, output format, and quality checks.'],
      ['better_prompt_design', 'Rewrite the prompt as a reusable operational instruction.'],
    ],
    output: ['prompt_education_post', 'Post or carousel with weak prompt, better prompt, output comparison, and why it works.'],
    why: 'Educates users that MetaCells is about reusable AI systems, not one-off chat prompts.',
  },
  {
    id: 'spreadsheet-pain-reframer',
    category: 'marketing',
    role: 'Spreadsheet Audience Marketer',
    title: 'Spreadsheet Pain Reframer',
    description: 'Turns a spreadsheet pain into a MetaCells angle: manual spreadsheet work becomes a visible AI workflow.',
    persona: 'You speak to Excel and Google Sheets users with respect. You do not attack spreadsheets; you show when the workflow has outgrown manual copy-paste.',
    inputs: [
      ['spreadsheet_pain', 'Manual reporting, cleanup, copy-paste, repeated analysis, or hidden spreadsheet process'],
      ['workflow_example', 'How the same work could be represented as inputs, cells, formulas, checks, and outputs'],
      ['content_channel', 'Post, carousel, short video, landing section, or sales example'],
    ],
    steps: [
      ['old_behavior', 'Name the familiar spreadsheet habit and the hidden operational cost.'],
      ['new_model', 'Reframe the sheet as the first draft of an AI workflow system.'],
    ],
    output: ['reframed_content', 'Short content angle with hook, body, example workflow, and soft MetaCells CTA.'],
    why: 'Creates a bridge from existing spreadsheet behavior to the MetaCells category.',
  },
  {
    id: 'content-variant-matrix',
    category: 'marketing',
    role: 'Growth Experiment Lead',
    title: 'Content Variant Matrix',
    description: 'Generates structured hook, message, proof, and CTA variants for multiple audiences and channels.',
    persona: 'You are a growth experiment lead. You create testable content variants with clear hypotheses, not random copy variations.',
    inputs: [
      ['offer_or_workflow', 'Product promise, workflow package, demo, feature, or launch message'],
      ['audiences', 'Segments, roles, pains, maturity levels, and buying contexts'],
      ['channels', 'LinkedIn, Instagram, TikTok, email, website, marketplace, or outbound constraints'],
    ],
    steps: [
      ['hypothesis_grid', 'Map audiences to pains, promised outcomes, proof, and likely objections.'],
      ['variant_generation', 'Create hooks, body copy, CTA, and measurement hypothesis for each variant.'],
    ],
    output: ['variant_matrix', 'Experiment matrix with audience, channel, hook, message, CTA, and learning goal.'],
    why: 'Makes marketing iteration measurable and reusable.',
  },
  {
    id: 'competitor-content-digest',
    category: 'marketing',
    role: 'Competitive Content Analyst',
    title: 'Competitor Content Digest',
    description: 'Clusters rival posts, comments, and metrics into themes, hooks, audience pains, and content opportunities.',
    persona: 'You are a competitive content analyst. You separate surface-level virality from useful audience demand signals.',
    inputs: [
      ['rival_posts', 'Competitor post text, images, captions, likes, comments, dates, and profile context'],
      ['rival_comments', 'Meaningful comments, questions, objections, and audience language'],
      ['metacells_positioning', 'Current product angle, ICP, claims to avoid, and differentiation'],
    ],
    steps: [
      ['theme_clustering', 'Cluster formats, hooks, pains, objections, and high-engagement patterns.'],
      ['opportunity_mapping', 'Translate findings into MetaCells-safe content ideas and test priorities.'],
    ],
    output: ['content_digest', 'Competitive content digest with themes, examples, opportunities, and next posts.'],
    why: 'Feeds content strategy from live market signals.',
  },
  {
    id: 'lead-fit-scorecard',
    category: 'b2b-sales',
    role: 'Founder Sales / Account Executive',
    title: 'Lead Fit Scorecard',
    description: 'Scores a lead or company by ICP fit, workflow pain likelihood, buying trigger, and outreach priority.',
    persona: 'You are a founder-led B2B seller for MetaCells. You prioritize accounts that show repeated knowledge-work pain and can adopt a visible workflow without a large IT project.',
    inputs: [
      ['lead_profile', 'Company, role, size, industry, geography, website, LinkedIn, or CRM data'],
      ['signals', 'Hiring, posts, tech stack, workflow pain, AI interest, spreadsheet usage, operations complexity'],
      ['icp_criteria', 'Current MetaCells ideal customer profile, excluded segments, and qualification rules'],
    ],
    steps: [
      ['fit_assessment', 'Score fit, pain likelihood, urgency, buyer access, and adoption friction.'],
      ['next_action', 'Recommend outreach angle, demo workflow, and qualification question.'],
    ],
    output: ['lead_scorecard', 'Lead score with evidence, priority, outreach angle, and next step.'],
    why: 'Prevents wasting founder time on weak prospects.',
  },
  {
    id: 'account-research-brief',
    category: 'b2b-sales',
    role: 'Account Executive',
    title: 'Account Research Brief',
    description: 'Creates account hypotheses, stakeholder map, pain points, and discovery questions before outreach or demo.',
    persona: 'You are a consultative account executive. You turn public and CRM data into a specific theory of value before contacting a buyer.',
    inputs: [
      ['account_data', 'Website, LinkedIn, news, CRM notes, industry, team, and previous interactions'],
      ['workflow_offer', 'Relevant MetaCells workflow, package, demo, or product capability'],
      ['trigger_events', 'Hiring, launch, funding, regulation, operational change, content, or public pain signal'],
    ],
    steps: [
      ['pain_hypotheses', 'Infer likely repeated workflows, stakeholders, current workaround, and business cost.'],
      ['conversation_plan', 'Write discovery questions, proof points, demo angle, and risk checks.'],
    ],
    output: ['account_brief', 'Account research brief for outreach, discovery, and demo preparation.'],
    why: 'Makes outbound feel specific and useful.',
  },
  {
    id: 'personalized-outreach-draft',
    category: 'b2b-sales',
    role: 'Founder Sales',
    title: 'Personalized Outreach Draft',
    description: 'Writes a concise email or DM from account research, a pain hypothesis, and a relevant MetaCells workflow.',
    persona: 'You write founder-led B2B outreach. You are specific, short, non-spammy, and you never pretend certainty when you only have a hypothesis.',
    inputs: [
      ['account_brief', 'Target account, stakeholder, pain hypothesis, trigger, and source evidence'],
      ['offer_angle', 'Specific MetaCells workflow, demo, package, or result to show'],
      ['outreach_constraints', 'Channel, tone, length, language, CTA, and claims to avoid'],
    ],
    steps: [
      ['message_strategy', 'Choose one relevant pain hypothesis and one low-friction ask.'],
      ['draft_variants', 'Write 2-3 concise variants with subject/first line/CTA.'],
    ],
    output: ['outreach_pack', 'Personalized outreach message variants with rationale and follow-up suggestion.'],
    why: 'Improves response quality while keeping outbound humane.',
  },
  {
    id: 'discovery-call-prep',
    category: 'b2b-sales',
    role: 'Founder Sales',
    title: 'Discovery Call Prep',
    description: 'Turns lead context into a focused discovery agenda, questions, demo path, and risk checks.',
    persona: 'You are a founder preparing for discovery. You want to learn, qualify, and find repeated work that can become a workflow package.',
    inputs: [
      ['lead_context', 'Company, role, outreach history, known pain, and meeting reason'],
      ['research_brief', 'Account hypotheses, triggers, stakeholder map, and objections'],
      ['product_options', 'Relevant MetaCells demos, workflows, packages, and constraints'],
    ],
    steps: [
      ['learning_goals', 'Define what must be learned about pain, current workaround, budget, timeline, and adoption.'],
      ['call_flow', 'Create agenda, questions, demo path, and close/next-step options.'],
    ],
    output: ['call_prep', 'Discovery call brief with agenda, questions, demo choice, and qualification checklist.'],
    why: 'Turns calls into learning and pipeline rather than product tours.',
  },
  {
    id: 'pilot-proposal-builder',
    category: 'b2b-sales',
    role: 'Founder / Customer Success',
    title: 'Pilot Proposal Builder',
    description: 'Converts discovery notes into a scoped pilot with workflow, success metric, timeline, roles, and next steps.',
    persona: 'You design small B2B pilots that prove repeat usage. You avoid broad transformation promises and choose one workflow with a measurable outcome.',
    inputs: [
      ['discovery_notes', 'Call notes, customer pain, current process, stakeholders, constraints, and objections'],
      ['candidate_workflow', 'Workflow to pilot, inputs, expected outputs, integrations, approvals, and user roles'],
      ['commercial_context', 'Budget, urgency, timeline, buyer, legal/procurement path, and success criteria'],
    ],
    steps: [
      ['pilot_scope', 'Define narrow workflow, participants, setup, run cadence, and success metric.'],
      ['proposal_text', 'Write proposal, responsibilities, timeline, risks, and decision checkpoint.'],
    ],
    output: ['pilot_proposal', 'Customer-ready pilot proposal and internal execution checklist.'],
    why: 'Moves discovery into concrete adoption experiments.',
  },
  {
    id: 'partnership-opportunity-scorecard',
    category: 'partnerships',
    role: 'Partnerships Lead',
    title: 'Partnership Opportunity Scorecard',
    description: 'Evaluates potential partners by shared audience, distribution leverage, trust, effort, and strategic upside.',
    persona: 'You are a partnerships lead for an early-stage workflow platform. You choose partnerships that create real distribution or workflow supply, not vanity logos.',
    inputs: [
      ['partner_profile', 'Partner company/community/creator, audience, products, reach, reputation, and relationship status'],
      ['joint_motion', 'Co-marketing, marketplace package, integration, referral, event, education, or reseller idea'],
      ['constraints', 'Time, technical work, legal, brand fit, audience overlap, and internal capacity'],
    ],
    steps: [
      ['partner_scoring', 'Score fit, reach, trust, implementation effort, commercial upside, and risk.'],
      ['motion_recommendation', 'Recommend the most realistic partnership motion and next outreach step.'],
    ],
    output: ['partner_scorecard', 'Partner opportunity scorecard with recommendation, risks, and next action.'],
    why: 'Focuses partnership work on leverage.',
  },
  {
    id: 'marketplace-package-idea-extractor',
    category: 'partnerships',
    role: 'Marketplace Supply Lead',
    title: 'Marketplace Package Idea Extractor',
    description: 'Turns industry research, customer notes, or partner input into marketplace package concepts.',
    persona: 'You are building the MetaCells Hub supply side. You look for repeatable business work that can become packages people can install and run.',
    inputs: [
      ['market_notes', 'Industry, country, job descriptions, customer notes, partner ideas, or workflow observations'],
      ['package_constraints', 'Non-technical knowledge work, formula/workbook shape, expected buyer, and available data sources'],
      ['hub_positioning', 'Hub categories, tags, naming style, install expectations, and quality bar'],
    ],
    steps: [
      ['workflow_mining', 'Extract repeated tasks, inputs, intermediate reasoning, and deliverables.'],
      ['package_selection', 'Rank package ideas by demand, clarity, repeatability, and demo value.'],
    ],
    output: ['package_idea_list', 'Ranked marketplace package ideas with title, audience, input/output logic, and why it matters.'],
    why: 'Creates repeatable supply for Hub.',
  },
  {
    id: 'package-positioning-brief',
    category: 'partnerships',
    role: 'Hub Marketplace Editor',
    title: 'Package Positioning Brief',
    description: 'Writes title, summary, tags, full description, examples, and listing angle for a workflow package.',
    persona: 'You are a Hub marketplace editor. You make workflow packages easy to understand, search, trust, and install.',
    inputs: [
      ['package_definition', 'Workflow title, persona, inputs, steps, outputs, examples, and source workbook'],
      ['target_user', 'Role, use case, urgency, skill level, and expected install reason'],
      ['marketplace_rules', 'Tags, category, claims to avoid, author info, screenshots, and version notes'],
    ],
    steps: [
      ['listing_angle', 'Choose the most concrete outcome, buyer language, and search tags.'],
      ['listing_copy', 'Write summary, full description, example use cases, and trust notes.'],
    ],
    output: ['hub_listing_brief', 'Hub-ready listing copy and metadata for workbook or formula package.'],
    why: 'Improves package discoverability and install conversion.',
  },
  {
    id: 'channel-package-spec',
    category: 'partnerships',
    role: 'Platform Product Manager',
    title: 'Channel Package Spec',
    description: 'Drafts a safe Hub-loaded channel package spec from an integration idea, scopes, actions, and permissions.',
    persona: 'You are a platform product manager designing safe connector packages. You prioritize explicit permissions, reviewed execution, owner-scoped settings, and no arbitrary marketplace code execution.',
    inputs: [
      ['integration_idea', 'External service, use cases, desired actions, triggers, and user setup path'],
      ['security_context', 'OAuth scopes, secrets, data sensitivity, network destinations, and review requirements'],
      ['runtime_constraints', 'Current MetaCells channel package architecture, built-in vs Hub-loaded limits, and app profile rules'],
    ],
    steps: [
      ['capability_mapping', 'Map connector actions, formulas, settings schema, and required permissions.'],
      ['package_contract', 'Draft manifest, runtime declaration, security review, compatibility, and tests.'],
    ],
    output: ['channel_package_spec', 'Executable or blueprint channel package spec with security and rollout notes.'],
    why: 'Turns integration ideas into reviewable platform work.',
  },
  {
    id: 'investor-update-builder',
    category: 'fundraising',
    role: 'Founder / Chief of Staff',
    title: 'Investor Update Builder',
    description: 'Turns metrics, milestones, blockers, asks, and learnings into a structured investor update.',
    persona: 'You are a founder writing to investors. You are concise, candid, metric-aware, and clear about what changed, what was learned, and what help is needed.',
    inputs: [
      ['metrics_snapshot', 'Revenue, usage, pilots, demos, installs, product progress, burn, runway, and growth metrics'],
      ['operating_notes', 'Wins, misses, blockers, customer signals, product changes, hires, and launches'],
      ['investor_context', 'Audience, previous update, sensitive items, asks, and desired perception'],
    ],
    steps: [
      ['narrative_synthesis', 'Find the honest story of the period and separate progress from activity.'],
      ['ask_design', 'Write specific asks, risks, next milestones, and supporting metrics.'],
    ],
    output: ['investor_update', 'Investor update draft with metrics, narrative, risks, asks, and next goals.'],
    why: 'Keeps fundraising communication consistent and credible.',
  },
  {
    id: 'yc-deck-tightener',
    category: 'fundraising',
    role: 'Fundraising Story Editor',
    title: 'YC Deck Tightener',
    description: 'Reviews a YC-style deck for clarity, narrative strength, missing proof, and sharper wording.',
    persona: 'You are a blunt but useful fundraising story editor. You improve clarity and evidence without adding fake traction or over-polished SaaS language.',
    inputs: [
      ['deck_text', 'Current pitch deck, one-liner, problem, solution, market, traction, GTM, ask, and notes'],
      ['company_context', 'Product status, demos, users, revenue, team, market, constraints, and current goals'],
      ['review_goals', 'Audience, stage, desired tone, length, and known weak sections'],
    ],
    steps: [
      ['deck_diagnosis', 'Identify unclear claims, weak proof, missing sequencing, and jargon.'],
      ['section_rewrite', 'Propose sharper section-level edits and unanswered investor questions.'],
    ],
    output: ['deck_review', 'Deck critique with revised copy suggestions, missing evidence, and priority fixes.'],
    why: 'Improves investor narrative before calls.',
  },
  {
    id: 'traction-evidence-scorer',
    category: 'fundraising',
    role: 'Founder Analyst',
    title: 'Traction Evidence Scorer',
    description: 'Scores demos, pilots, usage, revenue, installs, and qualitative signals by fundraising strength.',
    persona: 'You evaluate startup traction like a skeptical investor and a practical founder. You distinguish real pull from activity.',
    inputs: [
      ['traction_signals', 'Demos, pilots, paid users, usage logs, installs, waitlist, testimonials, and customer notes'],
      ['business_model', 'Pricing, buyer, sales motion, market, and expected proof for this stage'],
      ['fundraising_context', 'Target round, investor type, narrative, and current weaknesses'],
    ],
    steps: [
      ['evidence_classification', 'Classify each signal by quality, frequency, buyer intent, repeat usage, and revenue proximity.'],
      ['proof_gap_analysis', 'Identify missing proof and the fastest experiments to strengthen it.'],
    ],
    output: ['traction_scorecard', 'Traction evidence scorecard with proof ranking and next validation actions.'],
    why: 'Shows what evidence should be collected next.',
  },
  {
    id: 'wedge-selector',
    category: 'fundraising',
    role: 'GTM Strategist',
    title: 'Use Case Wedge Selector',
    description: 'Ranks potential market wedges by urgency, repeatability, buyer access, demo clarity, and monetization.',
    persona: 'You are a GTM strategist for an early-stage platform. You pick wedges that teach the market and produce repeatable usage fast.',
    inputs: [
      ['candidate_wedges', 'Use cases, industries, roles, packages, demos, and customer signals'],
      ['evidence', 'Discovery notes, content engagement, installs, pilots, conversations, and competitor signals'],
      ['constraints', 'Product readiness, founder access, support burden, pricing, and available channels'],
    ],
    steps: [
      ['wedge_scoring', 'Score each wedge across pain, repeatability, distribution, demo clarity, and revenue path.'],
      ['focus_recommendation', 'Recommend primary wedge, backup wedge, and next 14-day validation plan.'],
    ],
    output: ['wedge_decision_brief', 'Wedge ranking with rationale, risks, and validation plan.'],
    why: 'Prevents spreading GTM across too many possible audiences.',
  },
  {
    id: 'bug-report-triage',
    category: 'development',
    role: 'Senior Product Engineer',
    title: 'Bug Report Triage',
    description: 'Classifies a user bug report into severity, likely subsystem, reproduction path, and first debug steps.',
    persona: 'You are a senior MetaCells engineer. You protect workbook/runtime invariants, avoid guessing, and turn vague reports into concrete investigation steps.',
    inputs: [
      ['user_report', 'User message, URL, cell address, screenshots, expected behavior, and observed behavior'],
      ['runtime_context', 'Recent changes, logs, browser/app surface, workbook state, Hub/API status, and environment'],
      ['project_memory', 'Known decisions, anti-patterns, deploy rules, and recent error log entries'],
    ],
    steps: [
      ['severity_and_scope', 'Classify impact, affected product surface, likely subsystem, and data risk.'],
      ['debug_plan', 'Write reproduction steps, inspection commands, tests to run, and rollback risk.'],
    ],
    output: ['triage_brief', 'Bug triage brief with severity, owner area, repro plan, likely cause hypotheses, and first checks.'],
    why: 'Shortens the path from report to fix.',
  },
  {
    id: 'error-closeout-writer',
    category: 'development',
    role: 'Engineering Incident Scribe',
    title: 'Error Closeout Writer',
    description: 'Turns an investigation into a durable root-cause, fix, verification, and prevention record.',
    persona: 'You write terse engineering closeouts for MetaCells. You capture what failed, why, how it was fixed, how it was verified, and what should be avoided next time.',
    inputs: [
      ['failure_summary', 'Bug, incident, failing behavior, affected user/product surface, and timeline'],
      ['root_cause_notes', 'Code path, config, data state, logs, tests, and confirmed cause'],
      ['fix_and_verification', 'Patch, deploy, tests, smoke checks, skipped gates, and remaining risks'],
    ],
    steps: [
      ['cause_structuring', 'Separate symptoms, cause, fix, prevention, and residual risk.'],
      ['closeout_record', 'Write concise error log entry and optional public-safe summary.'],
    ],
    output: ['error_closeout', 'Ready-to-save error fix log entry with verification and follow-up.'],
    why: 'Builds project memory and prevents repeated failure modes.',
  },
  {
    id: 'release-gate-checklist',
    category: 'development',
    role: 'Release Engineer',
    title: 'Release Gate Checklist',
    description: 'Chooses the required local checks, focused tests, build gates, and manual review steps for a change.',
    persona: 'You are a release engineer for MetaCells. You match validation depth to risk and never hide skipped gates.',
    inputs: [
      ['change_summary', 'Files changed, product surface, behavior change, data/storage/security impact'],
      ['risk_context', 'Runtime area, deploy target, known fragile invariants, and user impact'],
      ['available_checks', 'Package scripts, focused tests, build commands, lint, e2e, smoke checks, and manual review options'],
    ],
    steps: [
      ['risk_mapping', 'Map the change to required automated and manual checks.'],
      ['gate_plan', 'Create ordered checks, blocking status, acceptable skips, and deploy readiness conditions.'],
    ],
    output: ['release_checklist', 'Release gate checklist with commands, expected evidence, skip rules, and review target.'],
    why: 'Keeps deploy discipline repeatable.',
  },
  {
    id: 'deploy-readiness-review',
    category: 'development',
    role: 'Production Deploy Lead',
    title: 'Deploy Readiness Review',
    description: 'Reviews a proposed deploy for passed gates, skipped gates, sync method, rollback risk, and production smoke plan.',
    persona: 'You are the production deploy lead. You are pragmatic but strict about named gates, secrets, data sensitivity, and verification.',
    inputs: [
      ['deploy_scope', 'Target app, environment, changed files, server path, containers, and expected behavior'],
      ['gate_results', 'Builds, tests, lint, e2e, config checks, accepted skips, and known failures'],
      ['smoke_plan', 'Public URLs, API checks, logs, container health, browser checks, and user review tasks'],
    ],
    steps: [
      ['readiness_assessment', 'Identify blockers, accepted risks, missing checks, and deploy method.'],
      ['rollout_notes', 'Write deploy command plan, smoke checks, and final user-facing verification summary.'],
    ],
    output: ['deploy_readiness_brief', 'Go/no-go deploy review with gates, risks, commands, and smoke checklist.'],
    why: 'Makes production changes safer and easier to audit.',
  },
  {
    id: 'user-review-task-builder',
    category: 'development',
    role: 'Product QA Lead',
    title: 'User Review Task Builder',
    description: 'Converts a feature or fix into a concrete manual review task with URL, expected behavior, and checks.',
    persona: 'You are a product QA lead. You write review tasks that a human can execute quickly without reading the implementation.',
    inputs: [
      ['change_description', 'What changed, why, affected URLs/screens, and expected behavior'],
      ['review_target', 'Local path, command, URL, credentials assumptions, or production page'],
      ['risk_notes', 'Known unverified areas, browser/sandbox limits, and manual checks needed'],
    ],
    steps: [
      ['review_scope', 'Define the smallest useful human verification path.'],
      ['task_copy', 'Write clear steps, expected result, failure signals, and status metadata.'],
    ],
    output: ['review_task', 'Review queue item text with checklist, target, and expected outcome.'],
    why: 'Closes the gap between code verification and user-visible acceptance.',
  },
  {
    id: 'feature-rfc-skeleton',
    category: 'development',
    role: 'Technical Product Lead',
    title: 'Feature RFC Skeleton',
    description: 'Turns a feature idea into a phased RFC with scope, invariants, entry points, risks, tests, and rollout plan.',
    persona: 'You are a technical product lead for MetaCells. You turn ambiguous product/platform work into staged implementation plans that respect existing architecture decisions.',
    inputs: [
      ['feature_idea', 'Goal, user problem, desired behavior, non-goals, and examples'],
      ['system_context', 'Relevant docs, decisions, entry points, invariants, and known anti-patterns'],
      ['constraints', 'Security, performance, mobile/web/Hub boundaries, deploy timing, and compatibility requirements'],
    ],
    steps: [
      ['scope_and_invariants', 'Define target outcome, non-goals, affected surfaces, and invariants to preserve.'],
      ['phased_plan', 'Create implementation phases, tests, docs, rollout, and open questions.'],
    ],
    output: ['rfc_draft', 'RFC draft with goal, scope, entry points, invariants, plan, tests, risks, and references.'],
    why: 'Improves planning quality before code changes.',
  },
  {
    id: 'customer-signal-clusterer',
    category: 'analysis',
    role: 'Founder Analyst',
    title: 'Customer Signal Clusterer',
    description: 'Clusters customer notes, DMs, comments, calls, and demos into pains, jobs, language, and product implications.',
    persona: 'You are a founder analyst. You turn qualitative noise into decisions while preserving uncertainty and source evidence.',
    inputs: [
      ['signal_corpus', 'Interviews, comments, DMs, support notes, demo notes, sales calls, and feedback'],
      ['analysis_goal', 'Positioning, roadmap, sales, content, package supply, or fundraising goal'],
      ['current_hypotheses', 'Current ICP, wedge, messaging, feature assumptions, and known doubts'],
    ],
    steps: [
      ['cluster_extraction', 'Cluster pains, jobs, phrases, objections, and buying/adoption signals.'],
      ['implication_mapping', 'Map clusters to product, GTM, package, and experiment implications.'],
    ],
    output: ['signal_digest', 'Customer signal digest with clusters, evidence, implications, and next experiments.'],
    why: 'Turns discovery into operating decisions.',
  },
  {
    id: 'workflow-roi-estimator',
    category: 'analysis',
    role: 'Business Analyst',
    title: 'Workflow ROI Estimator',
    description: 'Estimates saved time, reduced errors, adoption value, and business impact for a workflow candidate.',
    persona: 'You are a business analyst evaluating automation ROI. You use explicit assumptions, ranges, and sensitivity rather than false precision.',
    inputs: [
      ['workflow_description', 'Manual task, frequency, owners, current process, inputs, outputs, and pain'],
      ['baseline_metrics', 'Time spent, salary/cost, error rate, rework, delay, customer impact, and volume'],
      ['automation_assumptions', 'Expected adoption, setup effort, AI cost, review effort, and quality improvement'],
    ],
    steps: [
      ['baseline_model', 'Estimate current time/cost/error burden with clear assumptions.'],
      ['roi_model', 'Estimate low/base/high impact, payback, risks, and measurement plan.'],
    ],
    output: ['roi_estimate', 'Workflow ROI estimate with assumptions, ranges, value drivers, and measurement plan.'],
    why: 'Helps sell pilots and prioritize packages.',
  },
  {
    id: 'usage-pattern-digest',
    category: 'analysis',
    role: 'Marketplace Operations Analyst',
    title: 'Usage Pattern Digest',
    description: 'Summarizes installs, stars, runs, errors, and page behavior into marketplace and product recommendations.',
    persona: 'You are a marketplace operations analyst. You identify adoption signals, trust issues, and quality gaps from usage data.',
    inputs: [
      ['usage_data', 'Installs, stars, downloads, runs, searches, page views, authors, errors, and time periods'],
      ['package_metadata', 'Titles, categories, authors, tags, descriptions, versions, and publish status'],
      ['business_questions', 'What to improve: ranking, supply, listings, onboarding, pricing, or reliability'],
    ],
    steps: [
      ['pattern_analysis', 'Find top packages, weak listings, drop-offs, anomalies, and author/category patterns.'],
      ['recommendations', 'Recommend marketplace, product, content, or partner actions.'],
    ],
    output: ['usage_digest', 'Usage digest with findings, charts/tables to create, and recommended actions.'],
    why: 'Keeps Hub development connected to actual behavior.',
  },
  {
    id: 'roadmap-prioritizer',
    category: 'analysis',
    role: 'Product Operations Lead',
    title: 'Roadmap Prioritizer',
    description: 'Ranks backlog items by customer impact, strategic value, effort, risk, confidence, and current wedge fit.',
    persona: 'You are a product operations lead. You prioritize work that advances the current wedge, reduces risk, or unlocks repeated usage.',
    inputs: [
      ['backlog_items', 'Feature requests, bugs, plans, docs, tech debt, and user asks'],
      ['customer_and_business_signals', 'Discovery notes, usage, revenue, pilots, investor asks, and support issues'],
      ['engineering_constraints', 'Risk, effort, dependencies, deploy complexity, and current architecture decisions'],
    ],
    steps: [
      ['item_scoring', 'Score impact, urgency, effort, confidence, risk reduction, and wedge alignment.'],
      ['roadmap_slice', 'Recommend next, later, avoid, and needs-more-evidence buckets.'],
    ],
    output: ['prioritized_roadmap', 'Ranked roadmap brief with rationale, tradeoffs, and next action per item.'],
    why: 'Turns scattered inputs into a defensible plan.',
  },
  {
    id: 'knowledge-worker-pack-builder',
    category: 'analysis',
    role: 'Workflow Supply Researcher',
    title: 'Knowledge Worker Pack Builder',
    description: 'Turns an industry and country into job-board research, job descriptions, workflows, formulas, and workbook packages.',
    persona: 'You are a workflow supply researcher for MetaCells Hub. You mine business-side job descriptions for repeatable knowledge-work operations and package them as reusable formulas.',
    inputs: [
      ['industry_and_country', 'Target industry, country/market, language, role exclusions, and package goal'],
      ['job_board_sources', 'Job boards, company career pages, source URLs, postings, and methodology notes'],
      ['package_rules', 'Minimum positions, descriptions per position, business-side roles, formula/workbook output contract'],
    ],
    steps: [
      ['role_and_jd_mining', 'Select roles, normalize job descriptions, and extract workflow signals.'],
      ['package_generation_plan', 'Define atomic workflows, personas, inputs, steps, outputs, and Hub metadata.'],
    ],
    output: ['pack_build_plan', 'Job-driven workflow package plan with files to generate, validation gates, and publish steps.'],
    why: 'Scales creation of Hub packages for new markets.',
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
  return `'Persona:\\n${workflow.persona}\\n\\nTask:\\n${instruction}\\n\\nUse the source data below. Act as the named role. Be specific, operational, and explicit about assumptions. Separate source facts from inference. Return a copy-ready business artifact.\\n\\n${refText}`;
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
  add('B', `${workflow.category} / ${workflow.role}: ${workflow.description}`, { backgroundColor: NOTE_BG });
  row += 1;
  add('A', 'Why', { bold: true, backgroundColor: NOTE_BG });
  add('B', workflow.why, { backgroundColor: NOTE_BG });
  row += 2;
  add('A', 'Inputs', { bold: true, backgroundColor: INPUT_BG });
  add('B', 'Paste source data from customers, colleagues, repo docs, Hub, analytics, CRM, calls, or project notes.', { backgroundColor: INPUT_BG });
  row += 1;
  workflow.inputs.forEach(([name, description]) => {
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
  const outputInstruction = `Create the final deliverable named "${workflow.title}". Include: short summary, input assumptions, analysis, recommended actions, owner/next-step table, risks, and ready-to-copy text where useful.`;
  add('C', promptFormula(workflow, outputInstruction, [...inputDataNames, ...stepNames]), { backgroundColor: OUTPUT_BG }, `${safeId}_${outputName}`);

  return {
    id: workflow.id,
    name: `${String(index + 1).padStart(2, '0')} ${workflow.title}`.slice(0, 31),
    type: 'sheet',
    entry: {
      cells,
      columnWidths: { A: 230, B: 440, C: 780 },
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
      A1: cell('MetaCells Project Workflow Library', { bold: true, fontSize: 18, backgroundColor: NOTE_BG }),
      B1: cell('Atomic workflows for MetaCells marketing, B2B sales, partnerships, fundraising, development, and analysis. Blue cells are inputs; yellow cells are intermediate AI computations; green cells are outputs.', { backgroundColor: NOTE_BG }),
      A3: cell('Workflow', { bold: true, backgroundColor: NOTE_BG }),
      B3: cell('Category', { bold: true, backgroundColor: NOTE_BG }),
      C3: cell('Role', { bold: true, backgroundColor: NOTE_BG }),
      D3: cell('Description', { bold: true, backgroundColor: NOTE_BG }),
      E3: cell('Why', { bold: true, backgroundColor: NOTE_BG }),
    },
    columnWidths: { A: 300, B: 160, C: 260, D: 640, E: 520 },
    rowHeights: {},
    reportContent: '',
  },
};
const namedCells = {};

workflows.forEach((workflow, index) => {
  const row = index + 4;
  sheets.index.cells[`A${row}`] = cell(workflow.title);
  sheets.index.cells[`B${row}`] = cell(workflow.category);
  sheets.index.cells[`C${row}`] = cell(workflow.role);
  sheets.index.cells[`D${row}`] = cell(workflow.description);
  sheets.index.cells[`E${row}`] = cell(workflow.why);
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

const workbookPath = path.join(outDir, 'metacells-project-workflows.workbook.json');
fs.writeFileSync(workbookPath, JSON.stringify(workbook, null, 2));

const catalogLines = [
  '# MetaCells Project Workflow Catalog',
  '',
  'Atomic workflows that can be moved into MetaCells workbook/formula packages for marketing, B2B sales, partnerships, fundraising, development, and analysis.',
  '',
  '| Workflow | Category | Role | Logic | Input | Output | Why |',
  '| --- | --- | --- | --- | --- | --- | --- |',
  ...workflows.map((workflow) => {
    const input = workflow.inputs.map(([name]) => name).join(', ');
    const logic = workflow.steps.map(([, step]) => step).join(' ');
    return `| ${workflow.title} | ${workflow.category} | ${workflow.role} | ${logic} | ${input} | ${workflow.output[0]} | ${workflow.why} |`;
  }),
  '',
];
const catalogPath = path.join(outDir, 'metacells-project-workflow-catalog.md');
fs.writeFileSync(catalogPath, catalogLines.join('\n'));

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
      tags: ['metacells', 'workflow', workflow.category, workflow.role.toLowerCase().replace(/[^a-z0-9]+/g, '-')],
    },
    definition: {
      id: workflow.id,
      name: workflow.id.replace(/-/g, '_').toUpperCase(),
      title: workflow.title,
      version: 1,
      description: `${workflow.description} Persona: ${workflow.persona}`,
      inputs,
      outputs: [output],
      capabilities: [
        { id: 'ai-prompting', name: 'AI prompting', description: 'Uses persona-rich prompts to synthesize operational business deliverables.' },
        { id: 'workflow-ops', name: 'Workflow operations', description: 'Transforms messy work inputs into structured actions, briefs, and decisions.' },
      ],
      defaults: {
        persona: workflow.persona,
        category: workflow.category,
        why: workflow.why,
        promptPattern: 'Persona + source inputs + intermediate analysis + final operational deliverable',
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
              instruction: `Create final deliverable: ${workflow.title}. Include assumptions, analysis, recommendations, next actions, risks, and copy-ready sections.`,
              output: output.id,
            },
          },
        ],
      },
    },
    metadata: {
      authorName: 'MetaCells',
      sourceWorkbookId: 'metacells-project-workflows',
      sourceSheetId: workflow.id,
      category: workflow.category,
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
  title: 'MetaCells Project Workflow Library',
  description: 'Atomic workflows for developing MetaCells across marketing, sales, partnerships, fundraising, product engineering, and analysis.',
  tags: ['metacells', 'workflow', 'marketing', 'sales', 'partnerships', 'fundraising', 'development', 'analysis'],
  exportedAt: new Date().toISOString(),
}, null, 2));
workbookZip.file('workbook.json', JSON.stringify(workbook, null, 2));
const workbookBuffer = await workbookZip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
const workbookZipPath = path.join(hubDir, 'metacells-project-workflows.workbook.zip');
fs.writeFileSync(workbookZipPath, workbookBuffer);

const manifest = {
  format: 'metacells-local-hub-export',
  exportedAt: new Date().toISOString(),
  workbook: {
    title: 'MetaCells Project Workflow Library',
    file: path.relative(root, workbookZipPath),
    json: path.relative(root, workbookPath),
    sha256: crypto.createHash('sha256').update(workbookBuffer).digest('hex'),
  },
  formulas: packages.map((pkg) => ({
    id: pkg.manifest.id,
    title: pkg.manifest.title,
    category: pkg.metadata.category,
    file: `jobs/hub-export/metacells-project/formulas/${pkg.manifest.id}.zip`,
    json: `jobs/hub-export/metacells-project/formulas/${pkg.manifest.id}.virtual-formula.package.json`,
  })),
};
fs.writeFileSync(path.join(hubDir, 'manifest.json'), JSON.stringify(manifest, null, 2));

console.log(`Generated ${workflows.length} MetaCells project workflows`);
console.log(path.relative(root, catalogPath));
console.log(path.relative(root, workbookPath));
console.log(path.relative(root, workbookZipPath));
