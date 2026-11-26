export function fitScale(width, height, availableWidth, availableHeight) {
  if (Math.min(width, height, availableWidth, availableHeight) <= 0) return 1;
  // Keep native pixels when only the agent's alignment padding remains.
  if (width <= availableWidth && height <= availableHeight && availableWidth - width < 8 && availableHeight - height < 8) return 1;
  return Math.min(availableWidth / width, availableHeight / height);
}

export function guestResolution(width, height) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 8 || height < 8) return null;
  // Match the SPICE client's Xorg-compatible monitor size alignment.
  return { width: Math.floor(width / 8) * 8, height: Math.floor(height / 8) * 8 };
}

export function createGuestResize(getSize, { schedule = setTimeout, cancel = clearTimeout } = {}) {
  let client;
  let timer;
  let lastSize;
  function reset() {
    cancel(timer);
    timer = undefined;
    client = undefined;
    lastSize = undefined;
  }
  function queue() {
    cancel(timer);
    timer = undefined;
    if (!client?.agent_connected) return;
    timer = schedule(() => {
      timer = undefined;
      if (!client?.agent_connected) return;
      const available = getSize();
      const size = guestResolution(available.width, available.height);
      if (!size) return;
      const key = `${size.width}x${size.height}`;
      if (key === lastSize) return;
      try {
        client.resize_window(0, size.width, size.height, 32, 0, 0);
        lastSize = key;
      } catch (error) {
        client.log_warn?.(`Gastauflösung konnte nicht angefordert werden: ${error.message}`);
      }
    }, 200);
  }
  return { queue, reset, attach(connection) { reset(); client = connection; queue(); } };
}

export function guestPoint(width, height, rect, clientX, clientY) {
  return {
    x: Math.max(0, Math.min(width - 1, Math.floor((clientX - rect.left) * width / rect.width))),
    y: Math.max(0, Math.min(height - 1, Math.floor((clientY - rect.top) * height / rect.height))),
  };
}
