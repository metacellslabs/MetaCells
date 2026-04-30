import { useEffect, useMemo, useState } from 'react';
import { rpc } from '../../../../lib/rpc-client.js';
import { Link, useLocation, useNavigate, useSearchParam } from '../router.jsx';
import { AccountDropdown } from '../components/AccountDropdown.jsx';
import { AppPageHeader } from '../components/AppPageHeader.jsx';
import { AppPageTemplate } from '../components/AppPageTemplate.jsx';
import { MetaCellsLogo } from '../components/MetaCellsLogo.jsx';
import './billing-page.css';

function formatMoney(cents, currency = 'eur') {
  const amount = (Number(cents) || 0) / 100;
  try {
    return new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency: String(currency || 'eur').toUpperCase(),
    }).format(amount);
  } catch (_error) {
    return `${amount.toFixed(2)} ${String(currency || 'eur').toUpperCase()}`;
  }
}

function centsToEurosInput(cents) {
  const numeric = Number(cents) || 0;
  return String(Math.max(0, numeric / 100));
}

function eurosInputToCents(value) {
  return Math.round((Number(value) || 0) * 100);
}

function formatDate(value) {
  if (!value) return '-';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '-';
  return date.toLocaleString();
}

function normalizeList(value) {
  return Array.isArray(value) ? value : [];
}

function normalizeMobileBillingReturnTo(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    const path = String(parsed.pathname || '').replace(/^\/+|\/+$/g, '');
    if (parsed.protocol !== 'metacells:' || parsed.hostname !== 'billing' || path !== 'return') {
      return '';
    }
    parsed.username = '';
    parsed.password = '';
    parsed.hash = '';
    return parsed.toString();
  } catch (_error) {
    return '';
  }
}

function normalizeRelativePath(value, fallback = '/') {
  const normalized = String(value == null ? '' : value).trim();
  if (!normalized || !normalized.startsWith('/') || normalized.startsWith('//')) return fallback;
  return normalized;
}

function useBillingData() {
  const [state, setState] = useState({
    summary: null,
    usage: [],
    ledger: [],
    loading: true,
    error: '',
  });

  const refresh = () => {
    setState((current) => ({ ...current, loading: true, error: '' }));
    Promise.all([
      rpc('billing.getAccountSummary'),
      rpc('billing.listUsage', 100),
      rpc('billing.listLedger', 100),
    ])
      .then(([summary, usage, ledger]) => {
        setState({
          summary,
          usage: normalizeList(usage),
          ledger: normalizeList(ledger),
          loading: false,
          error: '',
        });
      })
      .catch((error) => {
        setState((current) => ({
          ...current,
          loading: false,
          error: String((error && (error.reason || error.message)) || 'Failed to load billing.'),
        }));
      });
  };

  useEffect(() => {
    refresh();
  }, []);

  return { ...state, refresh };
}

function BillingShell({ title, subtitle, children }) {
  useEffect(() => {
    document.body.classList.add('route-home');
    document.body.classList.remove('route-sheet');
    return () => {
      document.body.classList.remove('route-home');
    };
  }, []);

  return (
    <AppPageTemplate
      className="home-page billing-page"
      headerClassName="home-card billing-shell-header app-page-shell-header"
      bodyClassName="home-card app-page-shell-body billing-layout billing-layout--single-column"
      sidebarClassName="billing-sidebar billing-sidebar--hidden"
      contentClassName="app-page-shell-content billing-content"
      header={
        <AppPageHeader
          showLogo={false}
          showAccountMenu={false}
          top={
            <div className="billing-topbar">
              <Link className="app-page-header__brand billing-brand" to="/" aria-label="Go to home">
                <MetaCellsLogo
                  className="app-page-header__logo billing-logo"
                  decorative
                />
              </Link>
              <div className="billing-header-actions">
                <Link className="home-secondary-link app-page-back-link" to="/run">
                  ← Back
                </Link>
                <Link className="home-secondary-link billing-header-link" to="/billing">
                  Balance
                </Link>
                <Link className="home-secondary-link billing-header-link" to="/settings?tab=billing">
                  Payments
                </Link>
                <Link className="home-secondary-link billing-header-link" to="/billing/usage">
                  Usage
                </Link>
                <Link className="home-primary-link billing-header-primary" to="/billing/top-up">
                  Top up
                </Link>
                <AccountDropdown />
              </div>
            </div>
          }
          title={title}
          subtitle={subtitle}
        />
      }
      sidebar={null}
      content={children}
    />
  );
}

function getLedgerAmountSign(entry) {
  const kind = String((entry && entry.kind) || '').trim().toLowerCase();
  if (kind === 'debit' || kind === 'reserve') return -1;
  return 1;
}

function getLedgerSignedAmount(entry) {
  return getLedgerAmountSign(entry) * (Number(entry && entry.amountCents) || 0);
}

function BillingOverview({ data }) {
  const summary = data.summary || {};
  const account = summary.account || {};
  const currency = summary.currency || account.currency || 'eur';
  const lowBalance =
    Number(summary.availableCents || 0) <= Number(account.lowBalanceThresholdCents || 0);
  const managedUsage = data.usage.filter((item) => item && item.managed === true);
  const totalUsageCost = managedUsage.reduce(
    (sum, item) => sum + (Number(item.costCents) || 0),
    0,
  );

  return (
    <BillingShell
      title="Billing"
      subtitle="Prepaid AI balance, managed-provider debits, and usage history."
    >
      {data.error ? <section className="billing-notice">{data.error}</section> : null}
      <section className="billing-grid">
        <article className={`billing-panel ${lowBalance ? 'billing-panel-warning' : ''}`}>
          <div className="billing-label">Available balance</div>
          <div className="billing-balance">{formatMoney(summary.availableCents, currency)}</div>
          <p className="billing-muted">
            Includes a {formatMoney(account.allowedOverdraftCents, currency)} overdraft allowance.
          </p>
        </article>
        <article className="billing-panel">
          <div className="billing-label">Reserved</div>
          <div className="billing-metric">{formatMoney(summary.reservedCents, currency)}</div>
          <p className="billing-muted">Used later for video and call reserves.</p>
        </article>
        <article className="billing-panel">
          <div className="billing-label">Managed usage cost</div>
          <div className="billing-metric">{formatMoney(totalUsageCost, currency)}</div>
          <p className="billing-muted">BYO/local provider usage is visible but not debited.</p>
        </article>
      </section>

      <section className="billing-panel">
        <div className="billing-section-head">
          <h2>Recent ledger</h2>
          <Link className="billing-link" to="/billing/usage">
            View usage
          </Link>
        </div>
        <LedgerTable entries={data.ledger.slice(0, 12)} currency={currency} />
      </section>
    </BillingShell>
  );
}

function TopUpForm({ compact = false }) {
  const [returnToParam] = useSearchParam('return_to');
  const [amount, setAmount] = useState('5');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const amountCents = useMemo(() => Math.round((Number(amount) || 0) * 100), [amount]);
  const mobileReturnTo = useMemo(() => normalizeMobileBillingReturnTo(returnToParam), [returnToParam]);

  const submit = async (event) => {
    event.preventDefault();
    setSubmitting(true);
    setError('');
    try {
      const session = await rpc(
        'billing.createTopUpCheckoutSession',
        amountCents,
        mobileReturnTo ? { returnTo: mobileReturnTo } : {},
      );
      if (session && session.checkoutUrl) {
        window.location.assign(session.checkoutUrl);
        return;
      }
      setError('Stripe did not return a checkout URL.');
    } catch (requestError) {
      setError(
        String(
          (requestError && (requestError.reason || requestError.message)) ||
            'Failed to create checkout session.',
        ),
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      <form className={`billing-form ${compact ? 'billing-form-compact' : ''}`} onSubmit={submit}>
        <label>
          <span>Amount, EUR</span>
          <input
            type="number"
            min="5"
            step="1"
            value={amount}
            onChange={(event) => setAmount(event.target.value)}
          />
        </label>
        <button className="billing-primary-button" type="submit" disabled={submitting || amountCents < 500}>
          {submitting ? 'Opening Stripe...' : 'Continue to Stripe Checkout'}
        </button>
      </form>
      <p className="billing-muted">
        Minimum top-up is 5 EUR. Apple Pay and Google Pay appear in Stripe Checkout when enabled for the account and device.
      </p>
      {mobileReturnTo ? (
        <p className="billing-muted">After the payment is credited, this page returns to the mobile app.</p>
      ) : null}
      {error ? <p className="billing-error">{error}</p> : null}
    </>
  );
}

function PaymentsPage({ data }) {
  return (
    <BillingShell
      title="Billing and payments"
      subtitle="Track AI expenses, review payment history, and add prepaid balance."
    >
      <BillingPaymentsContent data={data} />
    </BillingShell>
  );
}

function BillingPaymentsContent({ data }) {
  const summary = data.summary || {};
  const account = summary.account || {};
  const currency = summary.currency || account.currency || 'eur';
  const debits = data.ledger.filter((entry) => String(entry && entry.kind).toLowerCase() === 'debit');
  const credits = data.ledger.filter((entry) => String(entry && entry.kind).toLowerCase() === 'credit');
  const totalSpent = debits.reduce((sum, entry) => sum + (Number(entry.amountCents) || 0), 0);
  const totalPaid = credits.reduce((sum, entry) => sum + (Number(entry.amountCents) || 0), 0);
  const managedUsage = data.usage.filter((item) => item && item.managed === true);
  const recentUsageCost = managedUsage.reduce(
    (sum, item) => sum + (Number(item.costCents) || 0),
    0,
  );

  return (
    <>
      {data.error ? <section className="billing-notice">{data.error}</section> : null}
      <section className="billing-grid billing-grid-four">
        <article className="billing-panel">
          <div className="billing-label">Available balance</div>
          <div className="billing-balance">{formatMoney(summary.availableCents, currency)}</div>
          <p className="billing-muted">Current prepaid balance for managed providers.</p>
        </article>
        <article className="billing-panel">
          <div className="billing-label">Total paid</div>
          <div className="billing-metric">{formatMoney(totalPaid, currency)}</div>
          <p className="billing-muted">Credits from Stripe checkout and manual top-ups.</p>
        </article>
        <article className="billing-panel">
          <div className="billing-label">Total spent</div>
          <div className="billing-metric">{formatMoney(totalSpent, currency)}</div>
          <p className="billing-muted">Debits from managed AI provider usage.</p>
        </article>
        <article className="billing-panel">
          <div className="billing-label">Recent usage</div>
          <div className="billing-metric">{formatMoney(recentUsageCost, currency)}</div>
          <p className="billing-muted">Last {managedUsage.length} managed usage events.</p>
        </article>
      </section>

      <section className="billing-payments-layout">
        <article className="billing-panel billing-top-up-panel">
          <div className="billing-section-head">
            <h2>Add funds</h2>
          </div>
          <TopUpForm compact />
        </article>
        <article className="billing-panel">
          <div className="billing-section-head">
            <h2>Payments and charges</h2>
            <Link className="billing-link" to="/billing/usage">
              Usage detail
            </Link>
          </div>
          <LedgerTable entries={data.ledger} currency={currency} signedAmounts />
        </article>
      </section>

      <section className="billing-panel">
        <div className="billing-section-head">
          <h2>Recent expenses</h2>
          <Link className="billing-link" to="/billing/top-up">
            Top up only
          </Link>
        </div>
        <UsageTable usage={data.usage.slice(0, 20)} currency={currency} />
      </section>
    </>
  );
}

function AutoTopUpSettingsCard({
  data,
  billingDraft,
  onBillingDraftChange,
  onSaveBillingSettings,
  savingBillingSettings,
  billingDirty,
}) {
  const summary = data.summary || {};
  const account = summary.account || {};
  const autoTopUp = summary.autoTopUp || {};
  const currency = summary.currency || account.currency || 'eur';
  const [setupSubmitting, setSetupSubmitting] = useState(false);
  const [setupError, setSetupError] = useState('');
  const [triggerSubmitting, setTriggerSubmitting] = useState(false);
  const [triggerMessage, setTriggerMessage] = useState('');
  const paymentMethodConfigured =
    autoTopUp.paymentMethodConfigured === true ||
    account.autoTopUpPaymentMethodConfigured === true;

  const startSetup = () => {
    setSetupSubmitting(true);
    setSetupError('');
    rpc('billing.createAutoTopUpSetupCheckoutSession')
      .then((session) => {
        if (session && session.checkoutUrl) {
          window.location.assign(session.checkoutUrl);
          return;
        }
        setSetupSubmitting(false);
        setSetupError('Stripe did not return a setup URL.');
      })
      .catch((error) => {
        setSetupSubmitting(false);
        setSetupError(
          String(
            (error && (error.reason || error.message)) ||
              'Failed to open payment method setup.',
          ),
        );
      });
  };

  const triggerNow = () => {
    setTriggerSubmitting(true);
    setTriggerMessage('');
    rpc('billing.triggerAutoTopUpNow')
      .then((result) => {
        setTriggerSubmitting(false);
        setTriggerMessage(
          result && result.triggered
            ? 'Auto top-up started.'
            : `Auto top-up skipped: ${String((result && result.reason) || 'not needed')}.`,
        );
        data.refresh();
      })
      .catch((error) => {
        setTriggerSubmitting(false);
        setTriggerMessage(
          String((error && (error.reason || error.message)) || 'Auto top-up failed.'),
        );
      });
  };

  return (
    <section className="billing-panel billing-auto-top-up-panel">
      <div className="billing-section-head">
        <h2>Auto top-up</h2>
        <span className={`billing-status-pill ${paymentMethodConfigured ? 'billing-status-pill-ok' : ''}`}>
          {paymentMethodConfigured ? 'payment method saved' : 'setup required'}
        </span>
      </div>
      <div className="billing-checkbox-row">
        <label className="billing-checkbox-label">
          <input
            type="checkbox"
            checked={billingDraft.autoTopUpEnabled === true}
            onChange={(event) =>
              onBillingDraftChange('autoTopUpEnabled', event.target.checked)
            }
          />
          <span>Enable auto top-up</span>
        </label>
      </div>
      <div className="billing-form billing-form-compact billing-auto-top-up-form">
        <label>
          <span>When balance is below, EUR</span>
          <input
            type="number"
            min="5"
            step="1"
            value={centsToEurosInput(billingDraft.autoTopUpThresholdCents)}
            onChange={(event) =>
              onBillingDraftChange(
                'autoTopUpThresholdCents',
                eurosInputToCents(event.target.value),
              )
            }
          />
        </label>
        <label>
          <span>Top up amount, EUR</span>
          <input
            type="number"
            min="5"
            step="1"
            value={centsToEurosInput(billingDraft.autoTopUpAmountCents)}
            onChange={(event) =>
              onBillingDraftChange(
                'autoTopUpAmountCents',
                eurosInputToCents(event.target.value),
              )
            }
          />
        </label>
      </div>
      <p className="billing-muted">
        Current threshold is {formatMoney(autoTopUp.autoTopUpThresholdCents, currency)}.
        Auto top-up uses the saved payment method when balance drops below the threshold.
      </p>
      <div className="billing-actions-row">
        <button
          className="billing-primary-button"
          type="button"
          onClick={onSaveBillingSettings}
          disabled={savingBillingSettings || !billingDirty}
        >
          {savingBillingSettings ? 'Saving...' : 'Save changes'}
        </button>
        <button
          className="billing-secondary-button"
          type="button"
          onClick={startSetup}
          disabled={setupSubmitting}
        >
          {setupSubmitting ? 'Opening Stripe...' : paymentMethodConfigured ? 'Update payment method' : 'Add payment method'}
        </button>
        <button
          className="billing-secondary-button"
          type="button"
          onClick={triggerNow}
          disabled={triggerSubmitting || !paymentMethodConfigured || billingDraft.autoTopUpEnabled !== true}
        >
          {triggerSubmitting ? 'Checking...' : 'Run now'}
        </button>
      </div>
      {autoTopUp.lastAttemptStatus ? (
        <p className="billing-muted">
          Last attempt: {autoTopUp.lastAttemptStatus}
          {autoTopUp.lastAttemptError ? ` (${autoTopUp.lastAttemptError})` : ''}
        </p>
      ) : null}
      {setupError ? <p className="billing-error">{setupError}</p> : null}
      {triggerMessage ? <p className="billing-muted">{triggerMessage}</p> : null}
    </section>
  );
}

function BillingSettingsSummary({ data }) {
  const summary = data.summary || {};
  const account = summary.account || {};
  const currency = summary.currency || account.currency || 'eur';
  const autoTopUp = summary.autoTopUp || {};
  const paymentMethodConfigured =
    autoTopUp.paymentMethodConfigured === true ||
    account.autoTopUpPaymentMethodConfigured === true;

  return (
    <section className="billing-panel billing-settings-summary">
      <div>
        <div className="billing-label">Available balance</div>
        <div className="billing-balance">{formatMoney(summary.availableCents, currency)}</div>
        <p className="billing-muted">
          Managed provider usage is debited from this prepaid balance.
        </p>
      </div>
      <div className="billing-settings-summary-side">
        <div className="billing-settings-kv">
          <span className="billing-label">Auto top-up</span>
          <span>{autoTopUp.autoTopUpEnabled ? 'Enabled' : 'Off'}</span>
        </div>
        <div className="billing-settings-kv">
          <span className="billing-label">Payment method</span>
          <span>{paymentMethodConfigured ? 'Saved' : 'Not set'}</span>
        </div>
        <div className="billing-settings-actions">
          <Link className="billing-secondary-button" to="/billing/top-up">
            Add funds
          </Link>
          <Link className="billing-secondary-button" to="/billing">
            Full billing
          </Link>
          <Link className="billing-link" to="/billing/usage">
            Usage
          </Link>
        </div>
      </div>
    </section>
  );
}

function UsagePage({ data }) {
  const currency = data.summary?.currency || 'eur';
  return (
    <BillingShell title="Usage" subtitle="Per-call AI provider accounting from server-side jobs.">
      {data.error ? <section className="billing-notice">{data.error}</section> : null}
      <section className="billing-panel">
        <UsageTable usage={data.usage} currency={currency} />
      </section>
    </BillingShell>
  );
}

function TopUpPage() {
  const location = useLocation();
  const searchParams = new URLSearchParams(String(location.search || '').replace(/^\?/, ''));
  const firstSignIn = searchParams.get('first_signin') === '1';
  const returnTo = normalizeRelativePath(searchParams.get('return_to'), '/');
  return (
    <BillingShell
      title={firstSignIn ? 'Add AI credits' : 'Top up'}
      subtitle={
        firstSignIn
          ? 'Add prepaid balance before running managed AI calculations in MetaCells.'
          : 'Add prepaid EUR balance through Stripe Checkout.'
      }
    >
      {firstSignIn ? (
        <section className="billing-panel billing-onboarding-callout">
          <div>
            <div className="billing-label">First sign-in setup</div>
            <p className="billing-muted">
              Managed AI providers debit this prepaid balance when formulas and assistant
              workflows run server-side calculations.
            </p>
          </div>
          <Link className="billing-link" to={returnTo}>
            Continue without top-up
          </Link>
        </section>
      ) : null}
      <section className="billing-panel billing-top-up-panel">
        <TopUpForm />
      </section>
    </BillingShell>
  );
}

function ReturnPage() {
  const [sessionId] = useSearchParam('session_id');
  const [setupSessionId] = useSearchParam('setup_session_id');
  const [returnToParam] = useSearchParam('return_to');
  const navigate = useNavigate();
  const [state, setState] = useState({ loading: true, status: null, error: '' });
  const mobileReturnTo = useMemo(() => normalizeMobileBillingReturnTo(returnToParam), [returnToParam]);

  useEffect(() => {
    if (String(setupSessionId || '').trim()) {
      setState({
        loading: false,
        status: { status: 'setup_returned' },
        error: '',
      });
      return;
    }
    const normalizedSessionId = String(sessionId || '').trim();
    if (!normalizedSessionId) {
      setState({ loading: false, status: null, error: 'Missing checkout session id.' });
      return;
    }
    rpc('billing.getCheckoutSessionStatus', normalizedSessionId)
      .then((status) => {
        setState({ loading: false, status, error: '' });
      })
      .catch((error) => {
        setState({
          loading: false,
          status: null,
          error: String((error && (error.reason || error.message)) || 'Failed to load checkout status.'),
        });
      });
  }, [sessionId, setupSessionId]);

  const status = String((state.status && state.status.status) || '').trim();
  const didCredit = status === 'credited';
  const mobileReturnUrl = useMemo(() => {
    if (!mobileReturnTo || !didCredit) return '';
    try {
      const parsed = new URL(mobileReturnTo);
      parsed.searchParams.set('status', status);
      if (sessionId) parsed.searchParams.set('session_id', sessionId);
      return parsed.toString();
    } catch (_error) {
      return '';
    }
  }, [didCredit, mobileReturnTo, sessionId, status]);

  useEffect(() => {
    if (!mobileReturnUrl) return;
    const timer = window.setTimeout(() => {
      window.location.assign(mobileReturnUrl);
    }, 600);
    return () => window.clearTimeout(timer);
  }, [mobileReturnUrl]);

  useEffect(() => {
    if (!didCredit || mobileReturnUrl) return;
    const timer = window.setTimeout(() => {
      navigate('/billing', { replace: true });
    }, 600);
    return () => window.clearTimeout(timer);
  }, [didCredit, mobileReturnUrl, navigate]);

  useEffect(() => {
    if (status !== 'setup_returned') return;
    const timer = window.setTimeout(() => {
      navigate('/settings?tab=billing', { replace: true });
    }, 1200);
    return () => window.clearTimeout(timer);
  }, [navigate, status]);

  return (
    <BillingShell title="Payment status" subtitle="Stripe returns here before or after webhook reconciliation.">
      <section className="billing-panel">
        {state.loading ? (
          <p className="billing-muted">Checking payment status...</p>
        ) : state.error ? (
          <p className="billing-error">{state.error}</p>
        ) : (
          <>
            <div className="billing-label">Status</div>
            <div className="billing-metric">{status || 'pending'}</div>
            <p className="billing-muted">
              {status === 'setup_returned'
                ? 'Payment method setup returned. Redirecting to billing settings...'
                : didCredit
                  ? 'Payment credited. Redirecting to billing...'
                  : 'If this is still pending, refresh in a moment. The app credits balance only from the verified webhook.'}
            </p>
            {mobileReturnUrl ? (
              <p className="billing-muted">
                Returning to the mobile app. <a className="billing-link" href={mobileReturnUrl}>Open app</a>
              </p>
            ) : null}
          </>
        )}
      </section>
    </BillingShell>
  );
}

function LedgerTable({ entries, currency, signedAmounts = false }) {
  if (!entries.length) return <p className="billing-muted">No ledger entries yet.</p>;
  return (
    <div className="billing-table-wrap">
      <table className="billing-table">
        <thead>
          <tr>
            <th>Time</th>
            <th>Kind</th>
            <th>Source</th>
            <th>Amount</th>
            <th>Model</th>
          </tr>
        </thead>
        <tbody>
          {entries.map((entry) => (
            <tr key={entry._id}>
              <td>{formatDate(entry.createdAt)}</td>
              <td>{entry.kind}</td>
              <td>{entry.source}</td>
              <td className={signedAmounts ? (getLedgerSignedAmount(entry) < 0 ? 'billing-negative' : 'billing-positive') : ''}>
                {signedAmounts && getLedgerSignedAmount(entry) < 0 ? '-' : ''}
                {formatMoney(entry.amountCents, entry.currency || currency)}
              </td>
              <td>{entry.modelId || '-'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function UsageTable({ usage, currency }) {
  if (!usage.length) return <p className="billing-muted">No usage events yet.</p>;
  return (
    <div className="billing-table-wrap">
      <table className="billing-table">
        <thead>
          <tr>
            <th>Time</th>
            <th>Provider</th>
            <th>Model</th>
            <th>Input</th>
            <th>Output</th>
            <th>Cost</th>
            <th>Cell</th>
          </tr>
        </thead>
        <tbody>
          {usage.map((item) => (
            <tr key={item._id}>
              <td>{formatDate(item.createdAt)}</td>
              <td>{item.providerId || item.providerType || '-'}</td>
              <td>{item.modelId || '-'}</td>
              <td>{Number(item.inputTokens || 0).toLocaleString()}</td>
              <td>{Number(item.outputTokens || 0).toLocaleString()}</td>
              <td>{formatMoney(item.costCents, item.currency || currency)}</td>
              <td>{item.cellId || '-'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function BillingDataPage({ mode }) {
  const data = useBillingData();
  if (data.loading) {
    return (
      <BillingShell title="Billing" subtitle="Loading prepaid balance and usage.">
        <section className="billing-panel">
          <p className="billing-muted">Loading billing...</p>
        </section>
      </BillingShell>
    );
  }
  if (mode === 'usage') return <UsagePage data={data} />;
  if (mode === 'payments') return <PaymentsPage data={data} />;
  return <BillingOverview data={data} />;
}

export function BillingPage({ mode = 'overview' }) {
  if (mode === 'top-up') return <TopUpPage />;
  if (mode === 'return') return <ReturnPage />;
  return <BillingDataPage mode={mode} />;
}

export function BillingSettingsSection({
  billingDraft = {
    autoTopUpEnabled: false,
    autoTopUpThresholdCents: 500,
    autoTopUpAmountCents: 1000,
  },
  onBillingDraftChange = () => {},
  onSaveBillingSettings = () => {},
  savingBillingSettings = false,
  billingDirty = false,
}) {
  const data = useBillingData();
  if (data.loading) {
    return (
      <section className="billing-panel">
        <p className="billing-muted">Loading billing...</p>
      </section>
    );
  }
  return (
    <div className="billing-settings-layout">
      {data.error ? <section className="billing-notice">{data.error}</section> : null}
      <BillingSettingsSummary data={data} />
      <AutoTopUpSettingsCard
        data={data}
        billingDraft={billingDraft}
        onBillingDraftChange={onBillingDraftChange}
        onSaveBillingSettings={onSaveBillingSettings}
        savingBillingSettings={savingBillingSettings}
        billingDirty={billingDirty}
      />
    </div>
  );
}
