import { test } from 'node:test';
import assert from 'node:assert/strict';
import { identityOf } from '../src/shared/identity.ts';

const parsed = {
  yearsExperience: 7, currentTitle: 'SDET', baseLocation: 'Pune', skillsStrong: [], skillsRusty: [],
  targetRoles: [], companyPreference: null,
  hardConstraints: {
    locationsAllowed: [], relocation: false, minSalaryLpa: null, excludedRoleTypes: [], noNightShift: false,
  },
};

test('identity comes from the first heading and the parsed profile', () => {
  assert.deepEqual(
    identityOf({ profileMarkdown: 'intro\n# Asha R. Rao\n## Tech', profileJson: parsed }),
    { name: 'Asha R. Rao', detail: 'SDET · Pune', initials: 'AR' });
});

test('identity copes with a missing heading, an unparsed profile, and none at all', () => {
  assert.equal(identityOf({ profileMarkdown: '## Tech', profileJson: parsed })?.name, 'Your profile');
  assert.equal(identityOf({ profileMarkdown: '# Asha', profileJson: null })?.detail, 'Not parsed yet');
  assert.equal(identityOf({ profileMarkdown: '# Asha', profileJson: null })?.initials, 'A');
  assert.equal(identityOf({ profileMarkdown: '', profileJson: null }), null);
});
