import { useEffect, useRef } from 'react';
import './toolbar-dropdown-menu.css';

export function ToolbarDropdown({
  className = '',
  triggerClassName = '',
  popoverClassName = '',
  open = false,
  disabled = false,
  closeOnMouseLeave = false,
  ariaLabel,
  title,
  onOpenChange,
  onMouseDown,
  trigger,
  children,
}) {
  const rootRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const handlePointerDown = (event) => {
      if (rootRef.current && !rootRef.current.contains(event.target)) {
        if (typeof onOpenChange === 'function') onOpenChange(false);
      }
    };
    window.addEventListener('mousedown', handlePointerDown);
    return () => window.removeEventListener('mousedown', handlePointerDown);
  }, [open, onOpenChange]);

  return (
    <div
      ref={rootRef}
      className={`overlay-dropdown${className ? ` ${className}` : ''}${open ? ' is-open' : ''}${
        disabled ? ' is-disabled' : ''
      }`}
      onMouseLeave={
        closeOnMouseLeave
          ? (event) => {
              if (!open) return;
              const nextTarget = event.relatedTarget;
              if (nextTarget && rootRef.current && rootRef.current.contains(nextTarget)) {
                return;
              }
              if (typeof onOpenChange === 'function') onOpenChange(false);
            }
          : undefined
      }
    >
      <button
        type="button"
        className={`overlay-dropdown-trigger${triggerClassName ? ` ${triggerClassName}` : ''}`}
        disabled={disabled}
        aria-label={ariaLabel}
        title={title}
        aria-haspopup="menu"
        aria-expanded={open ? 'true' : 'false'}
        onMouseDown={(event) => {
          event.preventDefault();
          if (typeof onMouseDown === 'function') onMouseDown(event);
        }}
        onClick={() => {
          if (disabled) return;
          if (typeof onOpenChange === 'function') onOpenChange(!open);
        }}
      >
        {trigger}
      </button>
      {open ? (
        <ToolbarDropdownPopover className={popoverClassName}>
          {children}
        </ToolbarDropdownPopover>
      ) : null}
    </div>
  );
}

export function ToolbarDropdownPopover({
  id,
  className = '',
  hidden = false,
  role = 'menu',
  children,
  ...props
}) {
  return (
    <div
      id={id}
      className={`overlay-dropdown-popover toolbar-dropdown-popover${
        className ? ` ${className}` : ''
      }`}
      role={role}
      hidden={hidden}
      {...props}
    >
      {children}
    </div>
  );
}

export function ToolbarDropdownOption({
  className = '',
  isActive = false,
  children,
  onMouseDown,
  ...props
}) {
  return (
    <button
      type="button"
      className={`toolbar-dropdown-option${isActive ? ' is-active' : ''}${
        className ? ` ${className}` : ''
      }`}
      onMouseDown={(event) => {
        event.preventDefault();
        if (typeof onMouseDown === 'function') onMouseDown(event);
      }}
      {...props}
    >
      {children}
    </button>
  );
}
