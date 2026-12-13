import { changePasswordProblem, newPasswordProblem, profileProblem, resetProblem, telUrl, versionLabel, whatsappUrl } from '../self-service';

describe('account self-service', () => {
  it('checks the profile names', () => {
    expect(profileProblem(' ', 'Shop')).toBe('auth.nameRequired');
    expect(profileProblem('Ali', 'x')).toBe('auth.shopRequired');
    expect(profileProblem('Ali', 'Shop')).toBeNull();
  });

  it('checks a new password and its confirmation', () => {
    expect(newPasswordProblem('short', 'short')).toBe('auth.passwordTooShort');
    expect(newPasswordProblem('long-enough', 'long-enougH')).toBe('auth.passwordsDiffer');
    expect(newPasswordProblem('long-enough', 'long-enough')).toBeNull();
  });

  it('asks for the current password, and a different new one', () => {
    expect(changePasswordProblem('', 'long-enough', 'long-enough')).toBe('profile.currentRequired');
    expect(changePasswordProblem('long-enough', 'long-enough', 'long-enough')).toBe('profile.samePassword');
    expect(changePasswordProblem('old-password', 'long-enough', 'long-enough')).toBeNull();
  });

  it('checks the reset form: phone, code, then password', () => {
    expect(resetProblem('123', '12345678', 'long-enough', 'long-enough')).toBe('auth.invalidPhone');
    expect(resetProblem('01012345678', '123', 'long-enough', 'long-enough')).toBe('auth.codeTooShort');
    expect(resetProblem('01012345678', '12345678', 'long-enough', 'nope')).toBe('auth.passwordsDiffer');
    expect(resetProblem('+20 101 234 5678', '12345678', 'long-enough', 'long-enough')).toBeNull();
  });

  it('builds the call and WhatsApp links', () => {
    expect(telUrl('02 2345-6789')).toBe('tel:0223456789');
    expect(telUrl('+20 100 111 2222')).toBe('tel:+201001112222');
    expect(whatsappUrl('01001112222')).toBe('https://wa.me/201001112222');
    expect(whatsappUrl('+201001112222')).toBe('https://wa.me/201001112222');
    expect(whatsappUrl('0223456789')).toBeNull();
  });

  it('labels the app version', () => {
    expect(versionLabel('1.2.0')).toBe('1.2.0');
    expect(versionLabel('1.2.0', 14)).toBe('1.2.0 (14)');
    expect(versionLabel(undefined)).toBe('—');
  });
});
