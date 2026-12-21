import test from 'node:test';
import assert from 'node:assert/strict';
import { visibleAccountDisplayName } from '../src/account-display-name.mjs';

// Synthetic host contract only: this field is NOT approved for a real site.
const verifiedField = {key:'fixture/profile/display-name',label:'Account display name'};
const row = (text, extra = {}) => ({...verifiedField,visible:true,readOnly:true,text,...extra});
const lookup = (...matches) => visibleAccountDisplayName({signedIn:true,verifiedField,matches});

test('a single visible, verified, read-only full name survives; unrelated records are ignored', () => {
  assert.equal(lookup(row('  Siobhán D’Arcy  '),row('Ignored', {key:'other'})), 'Siobhán D’Arcy');
  assert.equal(lookup(row('Charlton')), 'Charlton');
  assert.equal(lookup(row('Li\u00a0Wei')), 'Li Wei');
  assert.equal(lookup(row('Jose\u0301'),row('Hidden', {visible:false})), 'José');
});

test('unapproved, unsigned, hidden, ambiguous, or editable fields fail closed', () => {
  assert.equal(visibleAccountDisplayName({signedIn:true,matches:[row('Test Person')]}), null);
  assert.equal(visibleAccountDisplayName({signedIn:false,verifiedField,matches:[row('Test Person')]}), null);
  assert.equal(lookup(row('Test Person', {visible:false})), null);
  assert.equal(lookup(row('Test Person'),row('Different Person')), null);
  assert.equal(lookup(row('Test Person', {label:'Username'})), null);
  assert.equal(lookup(row('Test Person', {readOnly:false})), null);
});

test('never returns account numbers, handles, URLs, secret-like strings or navigation labels', () => {
  for (const text of ['123456', 'Fortune 023', 'user@example.invalid', 'https://example.invalid',
    '@alias', 'AA-1234-CODE', '+27 123456789', 'Deposit', 'Welcome Fortune', 'Account display name',
    '\u202aFortune', 'Fortune\nExample', 'A'.repeat(49), '']) {
    assert.equal(lookup(row(text)), null, JSON.stringify(text));
  }
});
