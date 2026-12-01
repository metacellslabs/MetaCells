import {
  bindCellInputEditingEvents,
  bindOverlayEditingInputEvents,
} from './editing-input-runtime.js';
import { bindCellFocusProxyEvents } from './keyboard-focus-proxy-runtime.js';
import { bindDelegatedCellShellEvents } from './keyboard-cell-shell-runtime.js';

export function bindGridInputEvents(app, options) {
  var opts = options && typeof options === 'object' ? options : {};
  bindOverlayEditingInputEvents(app);
  bindDelegatedCellShellEvents(app);
  if (Array.isArray(opts.inputs)) {
    opts.inputs.forEach(function (input) {
      bindCellInputEditingEvents(app, input);
      bindCellFocusProxyEvents(app, input);
    });
    return;
  }
  var iterate =
    typeof app.forEachInput === 'function'
      ? app.forEachInput.bind(app)
      : function (callback) {
          (app.inputs || []).forEach(callback);
        };
  iterate(function (input) {
    bindCellInputEditingEvents(app, input);
    bindCellFocusProxyEvents(app, input);
  });
}
