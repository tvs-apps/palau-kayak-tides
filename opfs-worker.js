// Streams large .ppack / .ptiles files into iOS OPFS in 4 MB chunks (zero RAM spike)
self.onmessage = async (e) => {
  const { id, cmd, filename, file } = e.data;
  try {
    const root = await navigator.storage.getDirectory();
    if (cmd === 'save') {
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
      } else {
        const wr = await fh.createWritable();
        let off = 0;
        while (off < total) {
          const ab = await file.slice(off, Math.min(off + CHUNK, total)).arrayBuffer();
          await wr.write(ab);
          off += ab.byteLength;
          self.postMessage({ id, progress: off / Math.max(1, total) });
        }
        await wr.close();
      }
      self.postMessage({ id, ok: true });
    } else if (cmd === 'delete') {
      await root.removeEntry(filename);
      self.postMessage({ id, ok: true });
    }
  } catch (err) {
    self.postMessage({ id, ok: false, error: err.message || String(err) });
  }
};
