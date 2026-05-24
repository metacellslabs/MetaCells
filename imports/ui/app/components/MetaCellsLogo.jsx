import { useEffect, useRef, useState } from 'react';
import '../../../../client/styles/toolbar.css';

function joinClassNames(...values) {
  return values.filter(Boolean).join(' ');
}

const ROBOT_LOGO_SRC = '/robot-logo.png';
const GAZE_MAX_OFFSET = 0.052;
const BROW_GESTURE_DURATION = 980;

function randomBetween(min, max) {
  return min + Math.random() * (max - min);
}

function useOccasionalRobotGaze(enabled) {
  const robotRef = useRef(null);
  const cursorRef = useRef({ x: 0, y: 0 });
  const frameRef = useRef(0);
  const activeRef = useRef(false);
  const [isWatching, setIsWatching] = useState(false);
  const [isBrowGesturing, setIsBrowGesturing] = useState(false);

  useEffect(() => {
    if (!enabled || typeof window === 'undefined') return undefined;
    const scheduleTimers = [];

    const setEyeOffset = (x, y) => {
      const node = robotRef.current;
      if (!node) return;
      node.style.setProperty('--robot-eye-x', `${x.toFixed(4)}em`);
      node.style.setProperty('--robot-eye-y', `${y.toFixed(4)}em`);
    };

    const updateEye = () => {
      frameRef.current = 0;
      const node = robotRef.current;
      if (!node || !activeRef.current) return;
      const rect = node.getBoundingClientRect();
      if (!rect.width || !rect.height) return;

      const centerX = rect.left + rect.width * 0.37;
      const centerY = rect.top + rect.height * 0.58;
      const dx = (cursorRef.current.x - centerX) / rect.width;
      const dy = (cursorRef.current.y - centerY) / rect.height;
      const distance = Math.hypot(dx, dy) || 1;
      const scale = Math.min(GAZE_MAX_OFFSET, distance) / distance;
      setEyeOffset(dx * scale, dy * scale);
    };

    const onPointerMove = (event) => {
      cursorRef.current = { x: event.clientX, y: event.clientY };
      if (!activeRef.current || frameRef.current) return;
      frameRef.current = window.requestAnimationFrame(updateEye);
    };

    const startWatching = () => {
      activeRef.current = true;
      setIsWatching(true);
      updateEye();
      const watchTimer = window.setTimeout(stopWatching, randomBetween(1400, 3600));
      scheduleTimers.push(watchTimer);
    };

    const stopWatching = () => {
      activeRef.current = false;
      setIsWatching(false);
      setEyeOffset(0, 0);
      const restTimer = window.setTimeout(startWatching, randomBetween(2400, 7200));
      scheduleTimers.push(restTimer);
    };

    const triggerBrowGesture = () => {
      setIsBrowGesturing(true);
      const endTimer = window.setTimeout(() => {
        setIsBrowGesturing(false);
      }, BROW_GESTURE_DURATION);
      const nextTimer = window.setTimeout(triggerBrowGesture, randomBetween(5200, 13800));
      scheduleTimers.push(endTimer, nextTimer);
    };

    window.addEventListener('pointermove', onPointerMove, { passive: true });
    const initialTimer = window.setTimeout(startWatching, randomBetween(700, 2600));
    const initialBrowTimer = window.setTimeout(triggerBrowGesture, randomBetween(3000, 9000));
    scheduleTimers.push(initialTimer, initialBrowTimer);

    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      scheduleTimers.forEach((timer) => window.clearTimeout(timer));
      if (frameRef.current) window.cancelAnimationFrame(frameRef.current);
    };
  }, [enabled]);

  return { robotRef, isWatching, isBrowGesturing };
}

export function MetaCellsLogo({
  className = '',
  variant = 'hero',
  compact = false,
  iconOnly = false,
  decorative = false,
  title = 'MetaCells',
}) {
  const accessibleLabel = decorative ? undefined : title;
  const isHero = variant === 'hero' && !iconOnly;
  const { robotRef, isWatching, isBrowGesturing } = useOccasionalRobotGaze(true);

  return (
    <span
      className={joinClassNames(
        'metacells-logo',
        variant ? `metacells-logo--${variant}` : '',
        compact ? 'metacells-logo--compact' : '',
        iconOnly ? 'metacells-logo--icon-only' : '',
        className,
      )}
      role={decorative ? undefined : 'img'}
      aria-label={accessibleLabel}
      aria-hidden={decorative ? 'true' : undefined}
    >
      <span
        className={joinClassNames(
          'metacells-logo__surface',
          isHero ? 'metacells-logo__surface--hero' : '',
        )}
        aria-hidden="true"
      >
        <span className="metacells-logo__corner metacells-logo__corner--top-left">
          <span className="metacells-logo__segment metacells-logo__segment--horizontal" />
          <span className="metacells-logo__segment metacells-logo__segment--vertical" />
        </span>
        <span className="metacells-logo__corner metacells-logo__corner--top-right">
          <span className="metacells-logo__segment metacells-logo__segment--horizontal" />
          <span className="metacells-logo__segment metacells-logo__segment--vertical" />
        </span>
        <span className="metacells-logo__corner metacells-logo__corner--bottom-left">
          <span className="metacells-logo__segment metacells-logo__segment--horizontal" />
          <span className="metacells-logo__segment metacells-logo__segment--vertical" />
        </span>
        <span className="metacells-logo__corner metacells-logo__corner--bottom-right">
          <span className="metacells-logo__segment metacells-logo__segment--horizontal" />
          <span className="metacells-logo__segment metacells-logo__segment--vertical" />
        </span>
        <span className="metacells-logo__content">
          <span
            ref={robotRef}
            className={joinClassNames(
              'metacells-logo__robot-wrap',
              isWatching ? 'metacells-logo__robot-wrap--watching' : '',
              isBrowGesturing ? 'metacells-logo__robot-wrap--brow-gesture' : '',
            )}
          >
            <img className="metacells-logo__robot" src={ROBOT_LOGO_SRC} alt="" />
            <span
              className="metacells-logo__robot-brow metacells-logo__robot-brow--left"
              aria-hidden="true"
            />
            <span
              className="metacells-logo__robot-brow metacells-logo__robot-brow--right"
              aria-hidden="true"
            />
            <span className="metacells-logo__robot-eye" aria-hidden="true">
              <span className="metacells-logo__robot-iris" />
            </span>
          </span>
          {iconOnly ? null : (
            <span className="metacells-logo__wordmark" aria-hidden="true">
              MetaCells
            </span>
          )}
        </span>
        <span className="metacells-logo__frame" />
        <span className="metacells-logo__dot" />
      </span>
    </span>
  );
}
