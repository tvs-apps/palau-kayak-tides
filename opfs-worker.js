// Streams large .ppack / .ptiles files into iOS OPFS in 4 MB chunks (zero RAM spike)
self.onmessage = async (e) => {
  const { id, cmd, file } = e.data;
  const filename = e.data.filename || e.data.name;
  try {
    const root = await navigator.storage.getDirectory();
    if (cmd === 'write' || cmd === 'save') {
      if (!filename || !file) throw new Error('Missing filename or file');
      const fh = await root.getFileHandle(filename, { create: true });
      const CHUNK = 4 * 1024 * 1024;
      const total = file.size;
      if (typeof fh.createSyncAccessHandle === 'function') {
        const access = await fh.createSyncAccessHandle();
        try {
          access.truncate(0);
          let off = 0;
          while (off < total) {
            const ab = await file.slice(off, Math.min(off + CHUNK, total)).arrayBuffer();
            access.write(new Uint8Array(ab), { at: off });
            off += ab.byteLength;
            self.postMessage({ id, progress: off / Math.max(1, total) });
          }
          access.flush();
        } finally {
          access.close();
        }
      } else if (typeof fh.createWritable === 'function') {
        const wr = await fh.createWritable();
        let off = 0;
        while (off < total) {
          const ab = await file.slice(off, Math.min(off + CHUNK, total)).arrayBuffer();
          await wr.write(ab);
          off += ab.byteLength;
          self.postMessage({ id, progress: off / Math.max(1, total) });
        }
        await wr.close();
      } else {
        throw new Error('Browser does not support OPFS file writing');
      }
      self.postMessage({ id, ok: true });
    } else if (cmd === 'delete') {
      if (!filename) throw new Error('Missing filename');
      await root.removeEntry(filename);
      self.postMessage({ id, ok: true });
    } else {
      self.postMessage({ id, ok: false, error: `Unknown OPFS command: ${cmd}` });
    }
  } catch (err) {
    self.postMessage({ id, ok: false, error: err && err.message ? err.message : String(err) });
  }
};
