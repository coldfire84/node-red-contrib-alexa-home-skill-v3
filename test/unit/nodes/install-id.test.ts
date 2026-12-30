import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
  chmodSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

/** When on, a write through a descriptor stops part way with ENOSPC. */
const failingWrite = vi.hoisted(() => ({ isOn: false }));

vi.mock('node:fs', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs')>();
  const failOrWrite: typeof real.writeFileSync = (target, data, options) => {
    if (failingWrite.isOn && typeof target === 'number') {
      real.writeFileSync(target, 'trunc');
      throw Object.assign(new Error('no space left on device'), {
        code: 'ENOSPC',
      });
    }
    real.writeFileSync(target, data, options);
  };
  return {
    ...real,
    default: { ...real, writeFileSync: failOrWrite },
    writeFileSync: failOrWrite,
  };
});

import {
  INSTALL_ID_FILE,
  createInstallIds,
} from '../../../src/nodes/install-id.js';

const UUID = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/;
const directories: string[] = [];

function userDir(): string {
  const directory = mkdtempSync(path.join(tmpdir(), 'install-id-'));
  directories.push(directory);
  return directory;
}

afterEach(() => {
  for (const directory of directories.splice(0)) {
    chmodSync(directory, 0o700);
    rmSync(directory, { recursive: true, force: true });
  }
});

describe('createInstallIds', () => {
  it('makes a random UUID per account node and keeps it across restarts', () => {
    const directory = userDir();
    const warn = vi.fn();
    const first = createInstallIds(directory, warn);
    const firstId = first.forAccountNode('conf-a');
    const secondId = first.forAccountNode('conf-b');
    expect(firstId).toMatch(UUID);
    expect(secondId).toMatch(UUID);
    expect(firstId).not.toBe(secondId);
    expect(first.forAccountNode('conf-a')).toBe(firstId);
    // A restart (or an upgrade of the add-in) reads the same file.
    const second = createInstallIds(directory, warn);
    expect(second.forAccountNode('conf-a')).toBe(firstId);
    expect(second.forAccountNode('conf-b')).toBe(secondId);
    expect(warn).not.toHaveBeenCalled();
    expect(
      JSON.parse(readFileSync(path.join(directory, INSTALL_ID_FILE), 'utf8')),
    ).toEqual({ installs: { 'conf-a': firstId, 'conf-b': secondId } });
  });

  it('writes the file readable by the owner only, and leaves no temporary file', () => {
    const directory = userDir();
    createInstallIds(directory, vi.fn()).forAccountNode('conf-a');
    const file = path.join(directory, INSTALL_ID_FILE);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readdirSync(directory)).toEqual([INSTALL_ID_FILE]);
  });

  it('creates a missing user directory for the owner only', () => {
    const directory = path.join(userDir(), 'new');
    createInstallIds(directory, vi.fn()).forAccountNode('conf-a');
    expect(statSync(directory).mode & 0o777).toBe(0o700);
  });

  const A_ID = '0f8e6a52-3c1d-4b7e-9a2f-5d4c3b2a1908';
  const B_ID = '1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d';

  it.each([
    ['not JSON', 'not json'],
    ['truncated', `{"installs":{"conf-x":"${A_ID}"`],
    ['without installs', '{"other":1}'],
    ['installs not an object', '{"installs":["x"]}'],
    ['null', 'null'],
  ])(
    'keeps a file that is %s, warns, and makes an ID for this run only',
    (_name, text) => {
      const directory = userDir();
      const file = path.join(directory, INSTALL_ID_FILE);
      writeFileSync(file, text);
      const warn = vi.fn();
      const ids = createInstallIds(directory, warn);
      const id = ids.forAccountNode('conf-a');
      expect(id).toMatch(UUID);
      expect(ids.forAccountNode('conf-a')).toBe(id);
      ids.forAccountNode('conf-b');
      expect(readFileSync(file, 'utf8')).toBe(text);
      expect(warn).toHaveBeenCalledOnce();
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('fix or delete it'),
      );
    },
  );

  it('keeps the valid IDs of a file with invalid entries, and never drops them', () => {
    const directory = userDir();
    const file = path.join(directory, INSTALL_ID_FILE);
    const text = JSON.stringify({
      installs: { 'conf-a': A_ID, 'conf-b': 'not-a-uuid', 'conf-c': 7 },
    });
    writeFileSync(file, text);
    const warn = vi.fn();
    const ids = createInstallIds(directory, warn);
    expect(ids.forAccountNode('conf-a')).toBe(A_ID);
    // Warned already, although conf-a's own ID is in the file.
    expect(warn).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('fix or delete it'),
    );
    expect(ids.forAccountNode('conf-b')).toMatch(UUID);
    expect(readFileSync(file, 'utf8')).toBe(text);
    expect(warn).toHaveBeenCalledOnce();
  });

  it('gives neither account node an ID that the file gives to both', () => {
    const directory = userDir();
    const file = path.join(directory, INSTALL_ID_FILE);
    const text = JSON.stringify({
      installs: { 'conf-a': A_ID, 'conf-b': A_ID, 'conf-c': B_ID },
    });
    writeFileSync(file, text);
    const ids = createInstallIds(directory, vi.fn());
    expect(ids.forAccountNode('conf-a')).not.toBe(A_ID);
    expect(ids.forAccountNode('conf-b')).not.toBe(A_ID);
    expect(ids.forAccountNode('conf-c')).toBe(B_ID);
    expect(readFileSync(file, 'utf8')).toBe(text);
  });

  it('finds shared IDs in a file that also has an invalid entry, and warns', () => {
    const directory = userDir();
    const file = path.join(directory, INSTALL_ID_FILE);
    const text = JSON.stringify({
      installs: { 'conf-a': A_ID, 'conf-b': A_ID, 'conf-x': 'not-a-uuid' },
    });
    writeFileSync(file, text);
    const warn = vi.fn();
    const ids = createInstallIds(directory, warn);
    const first = ids.forAccountNode('conf-a');
    const second = ids.forAccountNode('conf-b');
    expect(first).not.toBe(A_ID);
    expect(second).not.toBe(A_ID);
    expect(first).not.toBe(second);
    expect(warn).toHaveBeenCalledOnce();
    expect(readFileSync(file, 'utf8')).toBe(text);
  });

  it('removes its temporary file when the write fails part way', () => {
    const directory = userDir();
    const warn = vi.fn();
    failingWrite.isOn = true;
    try {
      expect(
        createInstallIds(directory, warn).forAccountNode('conf-a'),
      ).toMatch(UUID);
    } finally {
      failingWrite.isOn = false;
    }
    expect(readdirSync(directory)).toEqual([]);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('no space left on device'),
    );
  });

  it.skipIf(process.getuid?.() === 0)(
    'keeps a file it cannot read (not only a missing one) and the IDs in it',
    () => {
      const directory = userDir();
      const file = path.join(directory, INSTALL_ID_FILE);
      writeFileSync(file, JSON.stringify({ installs: { 'conf-a': A_ID } }));
      chmodSync(file, 0o000);
      const warn = vi.fn();
      expect(
        createInstallIds(directory, warn).forAccountNode('conf-b'),
      ).toMatch(UUID);
      chmodSync(file, 0o600);
      expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
        installs: { 'conf-a': A_ID },
      });
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('could not be read'),
      );
    },
  );

  it('does not follow or replace a link in place of the file', () => {
    const directory = userDir();
    const target = path.join(directory, 'elsewhere.json');
    writeFileSync(target, 'precious');
    symlinkSync(target, path.join(directory, INSTALL_ID_FILE));
    const warn = vi.fn();
    expect(createInstallIds(directory, warn).forAccountNode('conf-a')).toMatch(
      UUID,
    );
    expect(readFileSync(target, 'utf8')).toBe('precious');
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('not a regular file'),
    );
  });

  it.each(['constructor', '__proto__', 'toString', 'hasOwnProperty'])(
    'treats the account node ID %s as any other',
    (nodeId) => {
      const directory = userDir();
      const ids = createInstallIds(directory, vi.fn());
      const id = ids.forAccountNode(nodeId);
      expect(id).toMatch(UUID);
      expect(createInstallIds(directory, vi.fn()).forAccountNode(nodeId)).toBe(
        id,
      );
      const other = createInstallIds(directory, vi.fn()).forAccountNode(
        'conf-a',
      );
      expect(other).toMatch(UUID);
      expect(other).not.toBe(id);
    },
  );

  /** IDs that last for this run only: made, kept, and one warning. */
  function expectRunOnlyIds(directory: string | undefined) {
    const warn = vi.fn();
    const ids = createInstallIds(directory, warn);
    const firstId = ids.forAccountNode('conf-a');
    expect(firstId).toMatch(UUID);
    expect(ids.forAccountNode('conf-a')).toBe(firstId);
    ids.forAccountNode('conf-b');
    expect(warn).toHaveBeenCalledOnce();
    return warn;
  }

  it('without a user directory: an ID for this run only, and one warning', () => {
    const warn = expectRunOnlyIds(undefined);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining(
        'each restart of Node-RED appears to the service as a new client',
      ),
    );
  });

  it.skipIf(process.getuid?.() === 0)(
    'when the file cannot be written: the ID still works for this run, with one warning',
    () => {
      const directory = userDir();
      chmodSync(directory, 0o500);
      expectRunOnlyIds(directory);
    },
  );
});
