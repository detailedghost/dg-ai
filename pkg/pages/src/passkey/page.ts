import { renderPasskeyPage } from "./main";

void renderPasskeyPage(window);
window.addEventListener("hashchange", () => void renderPasskeyPage(window));
