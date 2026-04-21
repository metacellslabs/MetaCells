import { useEffect, useRef, useState } from 'react';
import {
  ToolbarDropdownOption,
  ToolbarDropdownPopover,
} from './ToolbarDropdownMenu.jsx';

export function OverlayDropdown({
  className = '',
  value,
  options,
  disabled = false,
  onChange,
  placeholder = 'Select',
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef(null);
  const closeDropdown = () => {
    setOpen(false);
  };
  const selectedOption =
    Array.isArray(options) && options.length
      ? options.find((option) => String(option.value || '') === String(value || '')) || null
      : null;

  useEffect(() => {
    if (!open) return undefined;
    const handlePointerDown = (event) => {
      if (rootRef.current && !rootRef.current.contains(event.target)) {
        closeDropdown();
      }
    };
    window.addEventListener('mousedown', handlePointerDown);
    return () => window.removeEventListener('mousedown', handlePointerDown);
  }, [open]);

  return (
    <div
      ref={rootRef}
      className={`overlay-dropdown${className ? ` ${className}` : ''}${open ? ' is-open' : ''}${
        disabled ? ' is-disabled' : ''
      }`}
    >
      <button
        type="button"
        className="overlay-dropdown-trigger"
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open ? 'true' : 'false'}
        onClick={() => {
          if (disabled) return;
          setOpen((current) => !current);
        }}
      >
        <span className="overlay-dropdown-trigger-label">
          {selectedOption ? selectedOption.label : placeholder}
        </span>
        <span className="overlay-dropdown-trigger-icon" aria-hidden="true">
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="m6 9 6 6 6-6" />
          </svg>
        </span>
      </button>
      {open ? (
        <ToolbarDropdownPopover className="overlay-dropdown-popover">
          {(options || []).map((option) => (
            <ToolbarDropdownOption
              key={String(option.value || '')}
              className="overlay-dropdown-option"
              isActive={String(option.value || '') === String(value || '')}
              onClick={() => {
                if (typeof onChange === 'function') onChange(String(option.value || ''));
                closeDropdown();
              }}
            >
              {option.label}
            </ToolbarDropdownOption>
          ))}
        </ToolbarDropdownPopover>
      ) : null}
    </div>
  );
}
