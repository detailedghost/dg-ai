const TEXT = {
	ended: "This link has expired or was already used. Run dg daemon settings to get a new link.",
	unreachable: "Could not reach the daemon. Check that it is running and try again.",
} as const;

type Answer = { status: number; body: { token?: string; sites?: string[]; error?: string } };

function element<K extends keyof HTMLElementTagNameMap>(
	doc: Document,
	tag: K,
	text = "",
): HTMLElementTagNameMap[K] {
	const node = doc.createElement(tag);
	node.textContent = text;
	return node;
}

/** Shows the PHI sites of the daemon and adds one, with a page token that lives only in this tab. */
export async function renderSettingsPage(
	win: Window,
	fetchFn: typeof fetch = globalThis.fetch.bind(globalThis),
): Promise<void> {
	const doc = win.document;
	const root = doc.getElementById("app");
	if (!root) return;
	const code = new URLSearchParams(win.location.hash.slice(1)).get("code");
	win.history.replaceState(win.history.state, "", win.location.pathname);

	const page = element(doc, "main");
	const message = element(doc, "p");
	page.append(element(doc, "h1", "DeeGee settings"), message);
	root.replaceChildren(page);
	const say = (text: string, role: "alert" | "status") => {
		message.textContent = text;
		message.setAttribute("role", role);
	};

	let token = "";
	const call = async (path: string, body?: object): Promise<Answer | undefined> => {
		try {
			const response = await fetchFn(`${win.location.origin}/settings/${path}`, {
				method: body ? "POST" : "GET",
				headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
				...(body ? { body: JSON.stringify(body) } : {}),
			});
			return { status: response.status, body: await response.json().catch(() => ({})) };
		} catch {
			return undefined;
		}
	};

	const session = code === null ? undefined : await call("session", { code });
	if (code === null || session?.status === 404) return say(TEXT.ended, "status");
	if (!session?.body.token) return say(session?.body.error ?? TEXT.unreachable, "alert");
	token = session.body.token;

	const section = element(doc, "section");
	const list = element(doc, "ul");
	const form = element(doc, "form");
	const label = element(doc, "label", "Site to add");
	const input = element(doc, "input");
	const button = element(doc, "button", "Add");
	label.htmlFor = input.id = "site";
	input.placeholder = "https://ehr.example.org";
	input.autocomplete = "off";
	input.spellcheck = false;
	const retry = element(doc, "button", "Try again");
	form.append(label, input, button);
	section.append(
		element(doc, "h2", "Sites with patient data"),
		element(doc, "p", "dg blocks captures of these sites and their subdomains. To remove a site, edit config.toml. Adding a site drops the comments in that file."),
		list,
		form,
	);

	const fail = (answer: Answer | undefined) => {
		if (answer?.status === 401) {
			section.remove();
			return say(TEXT.ended, "status");
		}
		say(answer?.body.error ?? TEXT.unreachable, "alert");
	};
	const refresh = async (): Promise<boolean> => {
		const answer = await call("data");
		const sites = answer?.body.sites;
		if (!sites) {
			section.remove();
			fail(answer);
			retry.remove();
			if (answer?.status !== 401) page.append(retry);
			return false;
		}
		list.replaceChildren(
			...(sites.length ? sites.map((site) => element(doc, "li", site)) : [element(doc, "p", "No site is listed.")]),
		);
		retry.remove();
		if (!section.isConnected) page.insertBefore(section, message);
		return true;
	};

	let added = "";
	const reload = async () => {
		if (await refresh()) return say(added, "status");
		if (added) say(`${added} ${message.textContent}`, "alert");
	};
	const save = async (site: string) => {
		const answer = await call("sites", { site });
		if (answer?.status !== 204) return fail(answer);
		input.value = "";
		added = `Added ${site}. Restart each pw session that is open now.`;
		await reload();
	};

	await refresh();
	retry.addEventListener("click", async () => {
		if (retry.disabled) return;
		retry.disabled = true;
		await reload();
		retry.disabled = false;
	});
	form.addEventListener("submit", async (event) => {
		event.preventDefault();
		const site = input.value.trim();
		if (button.disabled || !site) return;
		button.disabled = input.readOnly = true;
		await save(site);
		button.disabled = input.readOnly = false;
	});
}
