function SearchIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="16"
      height="16"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </svg>
  );
}

function ClearIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="14"
      height="14"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <circle cx="12" cy="12" r="9" />
      <path d="M9 9l6 6" />
      <path d="M15 9l-6 6" />
    </svg>
  );
}

export function UniversalSearchBox({
  id = '',
  label = 'Search',
  value = '',
  onChange,
  placeholder = 'Search',
  className = '',
  inputClassName = '',
  countText = '',
  ariaLabel = '',
  actionLabel = '',
  onAction = null,
  actionDisabled = false,
}) {
  const rootClassName = ['universal-search', className].filter(Boolean).join(' ');
  const fieldClassName = ['universal-search-input', inputClassName].filter(Boolean).join(' ');
  const wrapClassName = [
    'universal-search-input-wrap',
    actionLabel ? 'universal-search-input-wrap--with-action' : '',
    value ? 'universal-search-input-wrap--with-clear' : '',
  ]
    .filter(Boolean)
    .join(' ');

  function handleAction() {
    if (typeof onAction === 'function' && !actionDisabled) {
      onAction();
    }
  }

  return (
    <label className={rootClassName} htmlFor={id || undefined}>
      {label ? (
        <span className="universal-search-label">
          {label}
          {countText ? <span className="universal-search-count">{countText}</span> : null}
        </span>
      ) : null}
      <span className={wrapClassName}>
        <span className="universal-search-icon">
          <SearchIcon />
        </span>
        <input
          id={id || undefined}
          className={fieldClassName}
          type="search"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder={placeholder}
          aria-label={ariaLabel || placeholder || label || 'Search'}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && typeof onAction === 'function') {
              event.preventDefault();
              handleAction();
            }
          }}
        />
        {actionLabel ? (
          <button
            type="button"
            className="universal-search-action"
            onClick={handleAction}
            disabled={actionDisabled}
          >
            {actionLabel}
          </button>
        ) : null}
        {value ? (
          <button
            type="button"
            className="universal-search-clear"
            onClick={() => onChange('')}
            aria-label={`Clear ${String(label || 'search').toLowerCase()}`}
          >
            <ClearIcon />
          </button>
        ) : null}
      </span>
    </label>
  );
}
