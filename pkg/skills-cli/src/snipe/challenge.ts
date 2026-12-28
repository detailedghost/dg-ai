export const CHALLENGE_TITLE = /captcha|are you human|verify you are human|just a moment|attention required|access denied|too many requests|\b429\b|waiting room|queue/i;
export const CHALLENGE_PATH = /\/(checkpoint|challenge|captcha)(\/|$)/i;
export const CHALLENGE_SELECTORS =
	'iframe[src*="recaptcha"], iframe[src*="hcaptcha.com"], iframe[src*="challenges.cloudflare.com"], iframe[src*="arkoselabs.com"], iframe[src*="captcha-delivery.com"], iframe[src*="geo.captcha"], #challenge-form, [id^="px-captcha"], [data-sitekey], .h-captcha, .g-recaptcha, .cf-turnstile';
const CHALLENGE_PARTS = [
	/<iframe\b[^>]*\bsrc=[^>]*(?:recaptcha|hcaptcha\.com|challenges\.cloudflare\.com|arkoselabs\.com|captcha-delivery\.com|geo\.captcha)/i,
	/<[a-z][^>]*\sid=["']?(?:challenge-form|px-captcha)/i,
	/<[a-z][^>]*\sdata-sitekey\b/i,
	/<[a-z][^>]*\sclass=(?:"[^"]*|'[^']*|)\b(?:h-captcha|g-recaptcha|cf-turnstile)\b/i,
	/<form\b[^>]*\saction=["']?[^"'\s>]*\/(?:checkpoint|challenge|captcha)\b/i,
];

/** True for the source of a web page that is a bot check or a queue. */
export const isChallengePage = (html: string): boolean => CHALLENGE_TITLE.test(/<title\b[^>]*>([^<]*)/i.exec(html)?.[1] ?? "") || CHALLENGE_PARTS.some((part) => part.test(html));
