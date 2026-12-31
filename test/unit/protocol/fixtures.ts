import { readFileSync } from 'node:fs';
import path from 'node:path';

import { validateCommandMessage } from '../../contract/messages.js';
import { expect, it } from 'vitest';

/** Reads a JSON fixture from test/fixtures. */
export function loadFixtures(name: string): unknown {
  return JSON.parse(
    readFileSync(
      path.join(import.meta.dirname, '../../fixtures', name),
      'utf8',
    ),
  );
}

/** A command message with what the add-in should make of it. */
interface CommandFixture {
  readonly label: string;
  readonly message: unknown;
}

/**
 * One test per fixture: the message is valid against the MQTT contract, and
 * `check` passes.
 */
export function itMapsEach<Fixture extends CommandFixture>(
  fixtures: readonly Fixture[],
  check: (fixture: Fixture) => void,
): void {
  it.each(fixtures.map((fixture) => [fixture.label, fixture] as const))(
    '%s',
    (_label, fixture) => {
      expect(validateCommandMessage(fixture.message)).toMatchObject({
        ok: true,
      });
      check(fixture);
    },
  );
}

/** Sorts names alphabetically. */
export const byName = (left: string, right: string): number =>
  left.localeCompare(right);
