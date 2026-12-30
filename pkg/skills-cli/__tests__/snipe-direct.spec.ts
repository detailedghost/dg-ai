import { describe, expect, test } from "bun:test";
import { checkoutId, checkoutLink, productHandle, readCart, readVariant } from "../src/snipe/direct";
import { type Identity, strangeField } from "../src/snipe/identity";

const SHOP = "https://shop.example.test";
const ITEM = `${SHOP}/products/item-a?variant=7&pack=1&pack=2`;
const PAY = "https://shop.app";
const reply = (body: string, status = "200", type = "application/json") => `### Page\n- Page URL: ${ITEM}\n### Fetch\n- 12:00:00 fetch GET ${SHOP}/x → ${status}\n  response body: ${type}, 9 bytes\n    ${body}`;

const file = (...variants: object[]) => JSON.stringify({ id: 3, available: true, variants });
const seven = { id: 7, featured_image: { id: 5 }, available: true };
const eight = { id: 8, featured_image: null, available: true };

test.each([
	[file(seven), "200", "available"],
	[file(eight, { ...seven, available: false }), "200", "unavailable"],
	[`${file(seven, eight).slice(0, -8)}[redacted]…`, "200", "available"],
	[`${file(eight, { ...seven, available: false }).slice(0, -2)}…`, "200", "unavailable"],
	['{"id":7,"available":true,"variants":[{"id":8,"available":true}]}', "200", "not-listed"],
	['{"id":7,"available":true,"variants":[{"id":8,"available":true},…', "200", "unreadable"],
	['{"id":3,"variants":[{"id":7,"title":"One"},{"id":8,"available":true}]}', "200", "no-answer"],
	['{"id":3,"variants":[{"id":7,"title":"One"},{"id":8,"available":true},…', "200", "unreadable"],
	['{"id":3,"variants":[{"id":8,"featured_image":{"id":7,"x":1},"available":true},…', "200", "unreadable"],
	['{"description":"\\"variants\\":[{\\"id\\":7,\\"available\\":true}…', "200", "unreadable"],
	["[redacted]…", "200", "unreadable"],
	['{"id":3,"variants":[{"id":8,"available":false}],"related":[{"id":7,"available":true},…', "200", "not-listed"],
	['{"id":3, "variants" : [ {"id":7,"available":false}, {"id":8…', "200", "unavailable"],
	['{"id":3,"variants":[],"x":1…', "200", "unreadable"],
	['{"id":3,"variants":[{"id":8}],"x":1…', "200", "unreadable"],
	['{"id":3,"variants":[{"id":8,"parts":[{"id":1},{"id":7,"available":true},{"id":2}],"available":false},…', "200", "unreadable"],
	['{"kit":{"variants":[{"id":7,"available":true},{"id":8,"available":true}]},…', "200", "unreadable"],
	[file(eight), "200", "not-listed"],
	["", "200", "no-answer"],
	['{"id":3}', "200", "no-answer"],
	["{}", "404", "unavailable"],
	["{}", "429", "limited"],
	["{}", "503", "no-answer"],
	["{}", "failed", "no-answer"],
] as const)("the product file %s with status %s is %s", (body, status, state) => {
	expect(readVariant(reply(body, status), "7")).toBe(state);
});

test.each(["application/JSON; charset=utf-8", "text/JavaScript"])("a product file of the type %s is read", (type) => {
	expect(readVariant(reply(file(seven), "200", type), "7")).toBe("available");
});

test.each([
	["<html><head><title>Just a moment...</title>", "503"],
	['<title>Shop</title><form id = "challenge-form">', "200"],
	["<title>Down</title>", "503"],
	["<html>[redacted]…", "200"],
	["", "200"],
] as const)("the web page %p with status %s in place of a file ends the run", (body, status) => {
	expect(readVariant(reply(body, status, "text/HTML; charset=utf-8"), "7")).toBe("limited");
	expect(readCart(reply(body, status, "text/HTML; charset=utf-8"))).toBe("limited");
});

test("a web page with status 404 is a product that is not released", () => {
	expect(readVariant(reply("<title>Not found</title>", "404", "text/html"), "7")).toBe("unavailable");
	expect(readCart(reply("<title>Not found</title>", "404", "text/html"))).toBe("unknown");
});

test("a product description that names a challenge is not one", () => {
	expect(readVariant(reply(JSON.stringify({ description: "<title>Queue</title>", variants: [seven] })), "7")).toBe("available");
});

test.each([
	['{"note":"\\"item_count\\":0","item_count":1,"items":[]}', "200", "full"],
	['{"item_count":0,"items":[]}', "200", "empty"],
	['{"item_count":0,"items":[…', "200", "unknown"],
	["<html>", "200", "unknown"],
	['{"item_count":0}', "404", "unknown"],
	["", "430", "limited"],
] as const)("the cart %s with status %s is %s", (body, status, state) => {
	expect(readCart(reply(body, status))).toBe(state);
});

test("reads the parts of an address", () => {
	expect(productHandle(`${SHOP}/en-us/collections/new/products/item-a?variant=7`)).toBe("item-a");
	expect(productHandle(`${SHOP}/item`)).toBeUndefined();
	expect(checkoutLink(ITEM, "7")).toBe(`${SHOP}/cart/7:1?payment=shop_pay`);
	expect(checkoutLink(`${SHOP}/en-us/collections/new/products/item-a?variant=7`, "7")).toBe(`${SHOP}/en-us/cart/7:1?payment=shop_pay`);
	expect(checkoutId(`${SHOP}/checkouts/cn/example1/thank-you`)).toBe(checkoutId(`${PAY}/checkout/7/cn/example1`));
	expect(checkoutId(`${PAY}/pay/example`)).toBeUndefined();
});

test.each(["", "/en", "/en-us", "/fil", "/zh-Hant", "/es-419"])("the first part %p of an address is the same for a product and a checkout", (root) => {
	expect(checkoutLink(`${SHOP}${root}/products/item-a?variant=7`, "7")).toBe(`${SHOP}${root}/cart/7:1?payment=shop_pay`);
	for (const page of [`${SHOP}${root}/checkouts/cn/example1`, `${PAY}${root}/checkout/7/cn/example1`]) expect(checkoutId(page)).toBe("/cn/example1");
});

describe("which address belongs to the run", () => {
	const before: Identity = { item: ITEM, variant: "7", payOrigin: PAY };
	const after: Identity = { ...before, checkout: "/cn/example1" };

	test.each([
		["item", ITEM, undefined],
		["item", `${ITEM}&extra=1#top`, undefined],
		["item", ITEM.replace("variant=7", "variant=8"), "item"],
		["item", ITEM.replace("&pack=2", ""), "item"],
		["item", `${ITEM}&pack=3`, "item"],
		["item", `${ITEM}&variant=8`, "item"],
		["item", ITEM.replace("item-a", "item-b"), "item"],
		["item", ITEM.replace("shop.", "other."), "shop"],
		["item", undefined, "shop"],
		["link", `${SHOP}/cart`, undefined],
		["link", `${PAY}/checkout/7/cn/example2`, "checkout"],
		["link", "https://pay.example.test/", "shop"],
		["pay", `${PAY}/checkout/7/cn/example1`, undefined],
		["pay", `${PAY}/checkout/7/cn/example2`, "checkout"],
		["pay", `${PAY}/`, "checkout"],
		["pay", `${SHOP}/checkouts/cn/example1`, "shop"],
	] as const)("at the stage %s, %s gives %p", (stage, address, field) => {
		expect(strangeField(after, stage, address)).toBe(field as never);
	});

	test("with no checkout in the record, no Shop Pay page belongs to the run", () => {
		expect(strangeField(before, "pay", `${PAY}/checkout/7/cn/example1`)).toBe("checkout");
	});
});
