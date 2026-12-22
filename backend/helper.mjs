function decodeAudio(value) {
  if (typeof value === 'string') return value;
  if (Array.isArray(value) && value.every((item) => Number.isInteger(item) && item >= 0 && item <= 255)) {
    return Buffer.from(value).toString('base64');
  }
  return '';
}

function messageAudio(message) {
  return decodeAudio(message.audio ?? message.data ?? message.pcm16 ?? message.chunk);
}

export function startHelper(config, handlers) {
  if (typeof Bun === 'undefined' || typeof Bun.spawn !== 'function') {
    throw new Error('Magpie LiveSub requires Bun to start the native helper');
  }
  const process = Bun.spawn([config.helperPath, ...config.helperArgs], {
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'pipe'
  });
  let stdoutBuffer = '';
  let stderrBuffer = '';
  const readLines = async (stream, onLine, bufferName) => {
    for await (const chunk of stream) {
      const text = new TextDecoder().decode(chunk);
      if (bufferName === 'stdout') stdoutBuffer += text;
      else stderrBuffer += text;
      let buffer = bufferName === 'stdout' ? stdoutBuffer : stderrBuffer;
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || '';
      if (bufferName === 'stdout') stdoutBuffer = buffer;
      else stderrBuffer = buffer;
      for (const line of lines) onLine(line);
    }
    const buffer = bufferName === 'stdout' ? stdoutBuffer : stderrBuffer;
    if (buffer.trim()) onLine(buffer);
  };
  void readLines(process.stdout, (line) => {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      handlers.status?.('helper sent invalid NDJSON');
      return;
    }
    const audio = messageAudio(message);
    if (audio) handlers.audio?.(audio, message);
    else if (message.type === 'error') handlers.error?.(message.message || 'native helper error', message);
    else handlers.status?.(message.message || message.status || message.type || 'helper event', message);
  }, 'stdout').catch((error) => handlers.status?.(`helper output failed: ${error.message}`));
  void readLines(process.stderr, (line) => {
    if (line.trim()) handlers.status?.(`helper: ${line.trim().slice(0, 300)}`);
  }, 'stderr').catch(() => {});
  void process.exited.then((code) => handlers.exit?.(code));
  return {
    process,
    async send(message) {
      try {
        await process.stdin.write(`${JSON.stringify(message)}\n`);
        return true;
      } catch {
        return false;
      }
    },
    async stop(timeoutMs) {
      try {
        const line = JSON.stringify({ command: 'stop' }) + '\n';
        await process.stdin.write(line);
        await process.stdin.end();
      } catch {
        // The helper may already have exited.
      }
      await Promise.race([
        process.exited,
        new Promise((resolve) => setTimeout(resolve, timeoutMs))
      ]);
      if (process.exitCode === null) process.kill();
    }
  };
}
