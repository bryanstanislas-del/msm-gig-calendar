import { describe, it, expect, vi } from "vitest";

// Registration newsletter choice: tri-state (null unanswered / true Yes /
// false No), optional, and only an explicit Yes may record consent.

vi.mock("@supabase/supabase-js", () => ({ createClient: () => ({}) }));

const { NewsletterChoice, NEWSLETTER_CHOICES, shouldRecordNewsletterConsent } = await import("./App.jsx");
const { renderToStaticMarkup } = await import("react-dom/server");
const React = (await import("react")).default;

const render = (value) => renderToStaticMarkup(React.createElement(NewsletterChoice, { value, onChange: () => {} }));
const checkedRadios = (html) => (html.match(/<input[^>]*type="radio"[^>]*>/g) || []).filter(tag => /\schecked(=|\s|>|\/)/.test(tag));

describe("shouldRecordNewsletterConsent", () => {
  it("records consent only for an explicit Yes", () => {
    expect(shouldRecordNewsletterConsent(true)).toBe(true);
    for (const v of [false, null, undefined, "true", "yes", 1, {}]) expect(shouldRecordNewsletterConsent(v)).toBe(false);
  });
});

describe("NewsletterChoice", () => {
  it("is an accessible fieldset with the question as its legend and linked help text", () => {
    const html = render(null);
    expect(html).toMatch(/<fieldset[^>]*aria-describedby="msm-newsletter-help"/);
    expect(html).toContain("<legend");
    expect(html).toContain("Receive the MSM newsletter with gigs, new music and opportunities?");
    expect(html).toContain('id="msm-newsletter-help"');
    expect(html).toContain("Optional. Choose Yes to receive emails from Music Scene Magazine. You can unsubscribe at any time.");
  });

  it("offers Yes and No as one radio group with labelled inputs", () => {
    const html = render(null);
    const radios = html.match(/<input[^>]*type="radio"[^>]*>/g) || [];
    expect(radios.length).toBe(2);
    expect(radios.every(r => r.includes('name="msm-newsletter-choice"'))).toBe(true);
    expect(html).toMatch(/<label[^>]*for="msm-newsletter-yes"[\s\S]*?Yes<\/label>/);
    expect(html).toMatch(/<label[^>]*for="msm-newsletter-no"[\s\S]*?No<\/label>/);
    expect(NEWSLETTER_CHOICES.map(o => o.value)).toEqual([true, false]);
  });

  it("selects neither option when unanswered", () => {
    expect(checkedRadios(render(null))).toEqual([]);
  });

  it("selects exactly the chosen option", () => {
    const yes = checkedRadios(render(true));
    expect(yes.length).toBe(1);
    expect(yes[0]).toContain('id="msm-newsletter-yes"');
    const no = checkedRadios(render(false));
    expect(no.length).toBe(1);
    expect(no[0]).toContain('id="msm-newsletter-no"');
  });

  it("gives Yes and No equal prominence (identical styling when unselected)", () => {
    const labels = render(null).match(/<label[^>]*style="[^"]*"/g) || [];
    expect(labels.length).toBe(2);
    expect(labels[0].replace(/msm-newsletter-yes/, "X")).toBe(labels[1].replace(/msm-newsletter-no/, "X"));
  });
});
