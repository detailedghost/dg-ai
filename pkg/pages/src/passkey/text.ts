export const SOURCE_URL =
	"https://github.com/detailedghost/dg-ai/tree/master/pkg/pages/src/passkey";

export const NOTE =
	"Nothing is stored on this page. It only connects your passkey with the dg extension in your own browser. Your passkey stays in your own passkey store. This page never gets its private key. The dg extension keeps only the public key, in your browser on your computer. The request is in the part of the link after #. Your browser does not send that part to a server. This page sets no cookies and makes no network calls after it loads. Amazon Web Services delivers the page and sees your IP address to do that, as every web host does. We keep access logs off. AWS shows us only totals, such as the number of requests by country.";

export const CONTENT_SECURITY_POLICY =
	"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'none'; base-uri 'none'; form-action 'none'";

export const TEXT = {
	homeTitle: "dg remote approval",
	homeSteps:
		"Ask the agent for a link, then open that link here. The page shows what the agent asks for. You approve with your passkey.",
	reload: "If you reload this page, ask the agent for a new link.",
	invalid: "This link is not valid. Ask the agent for a new one.",
	ended: "This request ended. Ask the agent for a new one.",
	requestTitle: "Approve read-only access",
	readOnly: "Read-only for 15 minutes",
	reach: "The agent can open each address on this site with your sign-in.",
	fromAgent: "Text from the agent",
	approve: "Approve with passkey",
	answerLabel: "Answer token",
	answerHint: "Copy this token and paste it where the agent asked for it.",
	enrollTitle: "Connect a passkey to dg",
	enrollWhere:
		"Save this passkey on your phone. Do not save it in a password manager that this computer can unlock. An agent on that computer could then approve its own requests.",
	enrollSite:
		"A passkey of another site does not work here. A passkey is tied to its site.",
	newPasskey: "Make a new passkey",
	existingPasskey: "Use my existing passkey",
	cardLabel: "Device card",
	cardInput: "Paste your saved device card",
	connect: "Connect",
	saved:
		"Your passkey is saved. Confirm one more time to connect it to this computer.",
	saveCard: "Save this card. It is not a secret. You need it to add another computer.",
	cardMismatch: "This card does not match this passkey.",
	fingerprint: "Fingerprint",
	pinLabel: "Pin token",
	pinHint: "Copy this token and paste it in the dg extension Options.",
	copy: "Copy",
	copied: "Copied.",
	copyFailed: "Copy did not work. Select the text and copy it.",
	noWebAuthn:
		"This browser cannot use a passkey here. Open the link in the browser of your phone.",
	notAllowed:
		"No passkey answered. Try again. If you have no passkey for this page, add a device in the dg extension Options first.",
	failed: "The passkey did not work. Try again.",
	noPublicKey:
		"This browser did not give the public key of the new passkey. Use the browser of your phone.",
	wrongKeyType:
		"This passkey has a key type that dg cannot check. Use the passkey store of your phone.",
	sourceCode: "Source code",
	passkeyName: "dg approval",
	savedName: "Your passkey is named",
	relyingPartyName: "dg remote approval",
} as const;
