export const DAEMON_API_VERSION = 1;
export const DAEMON_BUS_NAME = 'io.github.gnpaone.TouchpadGestureMacrosDaemon';
export const DAEMON_OBJECT_PATH = '/io/github/gnpaone/TouchpadGestureMacrosDaemon';

export const DAEMON_INTERFACE_XML = `
<node>
  <interface name="${DAEMON_BUS_NAME}">
    <method name="Configure">
      <arg type="s" direction="in" name="configJson"/>
    </method>
    <method name="GetStatus">
      <arg type="s" direction="out" name="statusJson"/>
    </method>
    <method name="RefreshStatus"/>
    <method name="SetMonitor">
      <arg type="b" direction="in" name="enabled"/>
    </method>
    <method name="StartRecording">
      <arg type="u" direction="in" name="timeoutSec"/>
    </method>
    <method name="CancelRecording"/>
    <method name="NormalizeStroke">
      <arg type="s" direction="in" name="requestId"/>
      <arg type="s" direction="in" name="pointsJson"/>
    </method>
    <method name="SendKeyCombo">
      <arg type="s" direction="in" name="combo"/>
      <arg type="b" direction="in" name="releaseModifier"/>
      <arg type="ai" direction="in" name="keycodes"/>
    </method>
    <method name="SendMouseAction">
      <arg type="s" direction="in" name="action"/>
      <arg type="i" direction="in" name="amount"/>
    </method>
    <method name="Quit"/>
    <signal name="StatusChanged">
      <arg type="s" name="statusJson"/>
    </signal>
    <signal name="TouchPosition">
      <arg type="s" name="posJson"/>
    </signal>
    <signal name="EdgeActive">
      <arg type="b" name="active"/>
      <arg type="s" name="zone"/>
      <arg type="i" name="slot"/>
    </signal>
    <signal name="EdgeSwipe">
      <arg type="s" name="zone"/>
      <arg type="s" name="direction"/>
      <arg type="i" name="steps"/>
    </signal>
    <signal name="EdgeTap">
      <arg type="s" name="zone"/>
      <arg type="i" name="slot"/>
    </signal>
    <signal name="EdgeDoubleTap">
      <arg type="s" name="zone"/>
      <arg type="i" name="slot"/>
    </signal>
    <signal name="GestureMatched">
      <arg type="s" name="id"/>
      <arg type="s" name="name"/>
      <arg type="d" name="score"/>
    </signal>
    <signal name="GestureUnmatched">
      <arg type="d" name="score"/>
    </signal>
    <signal name="RecordingPreview">
      <arg type="s" name="pointsJson"/>
    </signal>
    <signal name="RecordingFinished">
      <arg type="s" name="pointsJson"/>
    </signal>
    <signal name="RecordingCancelled">
      <arg type="s" name="reason"/>
    </signal>
    <signal name="StrokeNormalized">
      <arg type="s" name="requestId"/>
      <arg type="s" name="pointsJson"/>
    </signal>
    <signal name="ErrorOccurred">
      <arg type="s" name="message"/>
    </signal>
  </interface>
</node>
`;

export const DBUS_BUS_NAME = 'org.gnome.Shell.Extensions.TouchpadGestureMacros';
export const DBUS_OBJECT_PATH = '/org/gnome/shell/extensions/TouchpadGestureMacros';

export const DBUS_INTERFACE_XML = `
<node>
  <interface name="${DBUS_BUS_NAME}">
    <method name="TestAction">
      <arg type="s" direction="in" name="actionJson"/>
    </method>
    <signal name="ActionTriggered">
      <arg type="s" name="eventJson"/>
    </signal>
  </interface>
</node>
`;

export const FEEDBACK_ONLY_KEYS = new Set([
  'show-panel-indicator',
  'show-osd',
  'show-hud-toast',
]);

export const MODIFIER_OPTIONS = [
  { id: 'left_ctrl', title: 'Left Ctrl', subtitle: 'Hold Left Ctrl', keycodes: [29] },
  { id: 'right_ctrl', title: 'Right Ctrl', subtitle: 'Hold Right Ctrl', keycodes: [97] },
  { id: 'any_ctrl', title: 'Either Ctrl', subtitle: 'Hold Left or Right Ctrl', keycodes: [29, 97] },
  { id: 'left_alt', title: 'Left Alt', subtitle: 'Hold Left Alt', keycodes: [56] },
  { id: 'right_alt', title: 'Right Alt', subtitle: 'Hold Right Alt', keycodes: [100] },
  { id: 'any_alt', title: 'Either Alt', subtitle: 'Hold Left or Right Alt', keycodes: [56, 100] },
  { id: 'left_super', title: 'Left Super', subtitle: 'Hold Left Super/Win key', keycodes: [125] },
  { id: 'right_super', title: 'Right Super', subtitle: 'Hold Right Super/Win key', keycodes: [126] },
  { id: 'any_super', title: 'Either Super', subtitle: 'Hold Left or Right Super/Win key', keycodes: [125, 126] },
  { id: 'left_shift', title: 'Left Shift', subtitle: 'Hold Left Shift', keycodes: [42] },
  { id: 'right_shift', title: 'Right Shift', subtitle: 'Hold Right Shift', keycodes: [54] },
  { id: 'any_shift', title: 'Either Shift', subtitle: 'Hold Left or Right Shift', keycodes: [42, 54] },
  { id: 'custom', title: 'Custom Key', subtitle: 'Capture any keyboard key or enter its Linux evdev keycode', keycodes: null },
];

export const TOP_TRIGGER_MODES = [
  { id: 'double_tap', title: 'Double-Tap', subtitle: 'Require two quick taps in a top slot' },
  { id: 'single_tap', title: 'Single-Tap', subtitle: 'Trigger immediately on one quick tap while modifier is held' },
];

export const ACTION_CATEGORIES = [
  { id: 'none', title: 'None / Disabled' },
  { id: 'audio_media', title: 'Audio & Media' },
  { id: 'display_system', title: 'Display & System' },
  { id: 'window', title: 'Window Management' },
  { id: 'keyboard', title: 'Keyboard Shortcut' },
  { id: 'mouse', title: 'Mouse Action' },
  { id: 'app', title: 'Open Application' },
  { id: 'command', title: 'Custom Command' },
];

export const ACTION_CATALOG = [
  { type: 'none', category: 'none', title: 'Disabled', icon: 'action-unavailable-symbolic' },

  { type: 'volume_up', category: 'audio_media', title: 'Volume Up', icon: 'audio-volume-high-symbolic', usesOsd: true },
  { type: 'volume_down', category: 'audio_media', title: 'Volume Down', icon: 'audio-volume-low-symbolic', usesOsd: true },
  { type: 'toggle_mute', category: 'audio_media', title: 'Toggle Mute', icon: 'audio-volume-muted-symbolic', usesOsd: true },
  { type: 'toggle_mic_mute', category: 'audio_media', title: 'Toggle Microphone Mute', icon: 'microphone-sensitivity-muted-symbolic', usesOsd: true },
  { type: 'switch_audio_output', category: 'audio_media', title: 'Switch Audio Output', icon: 'audio-speakers-symbolic' },
  { type: 'switch_audio_input', category: 'audio_media', title: 'Switch Audio Input', icon: 'audio-input-microphone-symbolic' },
  { type: 'media_play_pause', category: 'audio_media', title: 'Play / Pause Media', icon: 'media-playback-start-symbolic' },
  { type: 'media_next', category: 'audio_media', title: 'Next Track', icon: 'media-skip-forward-symbolic' },
  { type: 'media_prev', category: 'audio_media', title: 'Previous Track', icon: 'media-skip-backward-symbolic' },
  { type: 'media_seek_forward', category: 'audio_media', title: 'Seek Forward', icon: 'media-seek-forward-symbolic', hasSeconds: true },
  { type: 'media_seek_backward', category: 'audio_media', title: 'Seek Backward', icon: 'media-seek-backward-symbolic', hasSeconds: true },
  { type: 'media_seek_key_forward', category: 'audio_media', title: 'Seek Forward — Right Arrow', icon: 'go-next-symbolic' },
  { type: 'media_seek_key_backward', category: 'audio_media', title: 'Seek Backward — Left Arrow', icon: 'go-previous-symbolic' },

  { type: 'brightness_up', category: 'display_system', title: 'Brightness Up', icon: 'display-brightness-symbolic', usesOsd: true },
  { type: 'brightness_down', category: 'display_system', title: 'Brightness Down', icon: 'display-brightness-symbolic', usesOsd: true },
  { type: 'screenshot_ui', category: 'display_system', title: 'Screenshot / Capture UI', icon: 'applets-screenshooter-symbolic' },
  { type: 'screenshot_full', category: 'display_system', title: 'Screenshot Full Screen', icon: 'camera-photo-symbolic' },
  { type: 'screenshot_window', category: 'display_system', title: 'Screenshot Active Window', icon: 'preferences-system-windows-symbolic' },
  { type: 'screen_record', category: 'display_system', title: 'Toggle Screen Recording', icon: 'media-record-symbolic' },
  { type: 'switch_display', category: 'display_system', title: 'Switch Monitor / Display Mode', icon: 'video-display-symbolic' },
  { type: 'toggle_overview', category: 'display_system', title: 'Toggle Overview', icon: 'view-app-grid-symbolic' },
  { type: 'workspace_next', category: 'display_system', title: 'Next Workspace', icon: 'go-next-symbolic' },
  { type: 'workspace_prev', category: 'display_system', title: 'Previous Workspace', icon: 'go-previous-symbolic' },
  { type: 'toggle_dark_mode', category: 'display_system', title: 'Toggle Dark Mode', icon: 'weather-clear-night-symbolic' },
  { type: 'toggle_night_light', category: 'display_system', title: 'Toggle Night Light', icon: 'night-light-symbolic' },
  { type: 'toggle_dnd', category: 'display_system', title: 'Toggle Do Not Disturb', icon: 'notifications-disabled-symbolic' },
  { type: 'lock_screen', category: 'display_system', title: 'Lock Screen', icon: 'system-lock-screen-symbolic' },
  { type: 'suspend', category: 'display_system', title: 'Suspend System', icon: 'system-suspend-symbolic' },
  { type: 'power_menu', category: 'display_system', title: 'Power Off Dialog', icon: 'system-shutdown-symbolic' },

  { type: 'window_close', category: 'window', title: 'Close Active Window', icon: 'window-close-symbolic' },
  { type: 'window_toggle_maximize', category: 'window', title: 'Toggle Maximize Window', icon: 'window-maximize-symbolic' },
  { type: 'window_minimize', category: 'window', title: 'Minimize Window', icon: 'window-minimize-symbolic' },
  { type: 'window_toggle_fullscreen', category: 'window', title: 'Toggle Fullscreen', icon: 'view-fullscreen-symbolic' },
  { type: 'window_tile_left', category: 'window', title: 'Tile Window Left', icon: 'go-previous-symbolic' },
  { type: 'window_tile_right', category: 'window', title: 'Tile Window Right', icon: 'go-next-symbolic' },
  { type: 'window_toggle_above', category: 'window', title: 'Toggle Always on Top', icon: 'go-top-symbolic' },

  { type: 'key_combo', category: 'keyboard', title: 'Send Keyboard Shortcut / Key', icon: 'input-keyboard-symbolic' },
  { type: 'mouse_action', category: 'mouse', title: 'Send Mouse Click / Scroll', icon: 'input-mouse-symbolic' },
  { type: 'open_app', category: 'app', title: 'Launch Application', icon: 'application-x-executable-symbolic' },
  { type: 'command', category: 'command', title: 'Run Shell Command', icon: 'utilities-terminal-symbolic' },
];

export const MOUSE_ACTIONS = [
  { id: 'left_click', title: 'Left Click', scrollable: false },
  { id: 'right_click', title: 'Right Click', scrollable: false },
  { id: 'middle_click', title: 'Middle Click', scrollable: false },
  { id: 'double_click', title: 'Double Click', scrollable: false },
  { id: 'back', title: 'Mouse Back', scrollable: false },
  { id: 'forward', title: 'Mouse Forward', scrollable: false },
  { id: 'scroll_up', title: 'Scroll Up', scrollable: true },
  { id: 'scroll_down', title: 'Scroll Down', scrollable: true },
  { id: 'scroll_left', title: 'Scroll Left', scrollable: true },
  { id: 'scroll_right', title: 'Scroll Right', scrollable: true },
];

export const SWIPE_PAIR_PRESETS = [
  {
    id: 'volume',
    title: 'Volume Up / Down',
    shortLabel: 'VOL',
    axes: ['v', 'h'],
    positive: () => ({ type: 'volume_up', label: 'Volume Up', params: {} }),
    negative: () => ({ type: 'volume_down', label: 'Volume Down', params: {} }),
  },
  {
    id: 'brightness',
    title: 'Brightness Up / Down',
    shortLabel: 'BRT',
    axes: ['v', 'h'],
    positive: () => ({ type: 'brightness_up', label: 'Brightness Up', params: {} }),
    negative: () => ({ type: 'brightness_down', label: 'Brightness Down', params: {} }),
  },
  {
    id: 'media_seek',
    title: 'Media Seek Forward / Backward',
    shortLabel: 'SEEK',
    axes: ['v', 'h'],
    positive: s => ({ type: 'media_seek_forward', label: 'Seek Forward', params: { seconds: s } }),
    negative: s => ({ type: 'media_seek_backward', label: 'Seek Backward', params: { seconds: s } }),
  },
  {
    id: 'media_seek_keys',
    title: 'Media Seek — Arrow Keys',
    shortLabel: 'SEEK',
    axes: ['v', 'h'],
    positive: () => ({ type: 'media_seek_key_forward', label: 'Seek Forward — Right Arrow', params: {} }),
    negative: () => ({ type: 'media_seek_key_backward', label: 'Seek Backward — Left Arrow', params: {} }),
  },
  {
    id: 'media_track',
    title: 'Next / Previous Track',
    shortLabel: 'TRK',
    axes: ['v', 'h'],
    positive: () => ({ type: 'media_next', label: 'Next Track', params: {} }),
    negative: () => ({ type: 'media_prev', label: 'Previous Track', params: {} }),
  },
  {
    id: 'scroll',
    title: 'Scroll Up / Down',
    shortLabel: 'SCR',
    axes: ['v'],
    positive: () => ({ type: 'mouse_action', label: 'Scroll Up', params: { action: 'scroll_up', amount: 2 } }),
    negative: () => ({ type: 'mouse_action', label: 'Scroll Down', params: { action: 'scroll_down', amount: 2 } }),
  },
  {
    id: 'hscroll',
    title: 'Scroll Right / Left',
    shortLabel: 'SCR',
    axes: ['h'],
    positive: () => ({ type: 'mouse_action', label: 'Scroll Right', params: { action: 'scroll_right', amount: 2 } }),
    negative: () => ({ type: 'mouse_action', label: 'Scroll Left', params: { action: 'scroll_left', amount: 2 } }),
  },
  {
    id: 'workspace',
    title: 'Switch Workspace',
    shortLabel: 'WS',
    axes: ['v', 'h'],
    positive: (_s, axis) => (axis === 'v'
      ? { type: 'workspace_prev', label: 'Previous Workspace', params: {} }
      : { type: 'workspace_next', label: 'Next Workspace', params: {} }),
    negative: (_s, axis) => (axis === 'v'
      ? { type: 'workspace_next', label: 'Next Workspace', params: {} }
      : { type: 'workspace_prev', label: 'Previous Workspace', params: {} }),
  },
  {
    id: 'custom',
    title: 'Custom Actions',
    shortLabel: 'CUST',
    axes: ['v', 'h'],
  },
  {
    id: 'disabled',
    title: 'Disabled',
    shortLabel: 'OFF',
    axes: ['v', 'h'],
  },
];
