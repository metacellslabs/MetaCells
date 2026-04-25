import { useMemo, useState } from 'react';
import { useAuth } from '../auth.jsx';
import { useLocation, useNavigate } from '../router.jsx';
import {
  ToolbarDropdown,
  ToolbarDropdownOption,
} from './workbook/ToolbarDropdownMenu.jsx';

function buildAvatarInitials(user) {
  const name = String((user && user.name) || '').trim();
  if (name) {
    const parts = name.split(/\s+/).filter(Boolean).slice(0, 2);
    const initials = parts.map((part) => part.charAt(0).toUpperCase()).join('');
    if (initials) return initials;
  }
  const email = String((user && user.email) || '').trim();
  return email ? email.charAt(0).toUpperCase() : 'U';
}

export function AccountDropdown({
  className = 'app-page-header__auth-dropdown',
  triggerClassName = 'app-page-header__auth-trigger',
  popoverClassName = 'app-page-header__auth-popover',
  avatarClassName = 'app-page-header__avatar',
  triggerIconClassName = 'app-page-header__auth-trigger-icon',
  menuCopyClassName = 'app-page-header__auth-menu-copy',
  nameClassName = 'app-page-header__auth-name',
  emailClassName = 'app-page-header__auth-email',
  settingsPath = '/settings',
  ariaLabel = 'Open account menu',
  title = 'Account',
  menuItems = [],
}) {
  const auth = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const [menuOpen, setMenuOpen] = useState(false);
  const authUser = auth.user && typeof auth.user === 'object' ? auth.user : null;
  const initials = useMemo(() => buildAvatarInitials(authUser), [authUser]);
  const isSettingsPage =
    String(location && location.pathname ? location.pathname : '') === settingsPath;
  const visibleMenuItems = Array.isArray(menuItems)
    ? menuItems.filter((item) => item && item.hidden !== true)
    : [];

  if (!(auth.enabled === true && auth.authenticated === true)) {
    return null;
  }

  return (
    <ToolbarDropdown
      className={className}
      triggerClassName={triggerClassName}
      popoverClassName={popoverClassName}
      open={menuOpen}
      onOpenChange={setMenuOpen}
      ariaLabel={ariaLabel}
      title={title}
      trigger={
        <>
          <span className={avatarClassName} aria-hidden="true">
            {initials}
          </span>
          <span className={triggerIconClassName} aria-hidden="true">
            <svg viewBox="0 0 16 16" fill="none">
              <path
                d="M4 6.5 8 10l4-3.5"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </span>
        </>
      }
    >
      <div className={menuCopyClassName}>
        <span className={nameClassName}>
          {String((authUser && authUser.name) || '').trim() || 'Signed in'}
        </span>
        {String((authUser && authUser.email) || '').trim() ? (
          <span className={emailClassName}>{String(authUser.email || '').trim()}</span>
        ) : null}
      </div>
      {visibleMenuItems.map((item) => (
        <ToolbarDropdownOption
          key={String(item.id || item.label || '')}
          isActive={item.isActive === true}
          onClick={() => {
            setMenuOpen(false);
            if (typeof item.onSelect === 'function') {
              item.onSelect();
            }
          }}
        >
          {String(item.label || '').trim()}
        </ToolbarDropdownOption>
      ))}
      <ToolbarDropdownOption
        isActive={isSettingsPage}
        onClick={() => {
          setMenuOpen(false);
          if (!isSettingsPage) navigate(settingsPath);
        }}
      >
        Settings
      </ToolbarDropdownOption>
      <ToolbarDropdownOption
        onClick={() => {
          setMenuOpen(false);
          auth.logout();
        }}
      >
        Log out
      </ToolbarDropdownOption>
    </ToolbarDropdown>
  );
}
