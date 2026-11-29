import { describe, it, expect, vi, beforeEach } from "vitest";

// Regression coverage for the band registration / missing-profile repair.
// Root cause: signUp assumed handle_new_user() had created a profile,
// ignored errors and zero-row results, and returned a placeholder profile
// with no id; buildAuthFromSession treated permission errors as "no
// profile"; and EditProfile could save with profile.id === undefined.
// These tests drive the real DB methods against a mocked supabase client
// (same approach as dbPagination.test.js) and record every request made.

let calls;
let tableImpl;
let rpcImpl;
let signUpImpl;

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    from: (table) => tableImpl(table),
    rpc: (fn, args) => { calls.push({ rpc: fn, args }); return Promise.resolve(rpcImpl(fn, args)); },
    auth: { signUp: (args) => { calls.push({ auth: "signUp", args }); return Promise.resolve(signUpImpl(args)); } },
  }),
}));

const {
  DB, isUuid, normalizeEntityName, pendingAccountProfile, registerArtistAccount, PendingAccountPanel,
} = await import("./App.jsx");
const { renderToStaticMarkup } = await import("react-dom/server");
const React = (await import("react")).default;

const UID = "11111111-1111-4111-8111-111111111111";
const PID = "22222222-2222-4222-8222-222222222222";
const VID = "33333333-3333-4333-8333-333333333333";

// Chainable query builder that records each request and answers via
// respond(state). Supports the methods these code paths use.
function makeChain(table, respond) {
  const state = { table, op: "select", selectArgs: null, eqs: [], likes: [], limit: null, payload: null, single: false };
  const finish = () => { calls.push({ ...state }); return Promise.resolve(respond(state)); };
  const chain = {
    select(cols, opts) { state.selectArgs = [cols, opts]; return chain; },
    update(payload) { state.op = "update"; state.payload = payload; return chain; },
    eq(col, val) { state.eqs.push([col, val]); return chain; },
    like(col, val) { state.likes.push([col, val]); return chain; },
    limit(n) { state.limit = n; return chain; },
    maybeSingle() { state.single = true; return finish(); },
    then(resolve, reject) { return finish().then(resolve, reject); },
  };
  return chain;
}

const tableCalls = () => calls.filter(c => c.table);

beforeEach(() => {
  calls = [];
  tableImpl = (table) => makeChain(table, () => { throw new Error(`unexpected request to ${table}`); });
  rpcImpl = (fn) => { throw new Error(`unexpected rpc ${fn}`); };
  signUpImpl = () => { throw new Error("unexpected signUp"); };
});

describe("helpers", () => {
  it("isUuid accepts real UUIDs and rejects missing/placeholder ids", () => {
    expect(isUuid(PID)).toBe(true);
    for (const bad of [undefined, null, "", "undefined", "null", "123", `${PID}x`, 42]) expect(isUuid(bad)).toBe(false);
  });

  it("normalizeEntityName ignores case and repeated whitespace", () => {
    expect(normalizeEntityName("  Red   Light  SPIES ")).toBe("red light spies");
  });

  it("pendingAccountProfile is never editable (no id) and keeps the account type", () => {
    const p = pendingAccountProfile({ user_metadata: { profile_type: "fan" } });
    expect(p.pending).toBe(true);
    expect(p.id).toBeUndefined();
    expect(p.account_type).toBe("fan");
  });
});

describe("DB.findExistingArtist", () => {
  it("searches both band and solo_artist and keeps only exact normalised matches", async () => {
    rpcImpl = (fn, args) => ({
      data: args.p_entity_type === "band"
        ? [{ id: PID, name: "Red Light Spies", city: "Portsmouth" }, { id: "x", name: "Red Light Spies Tribute", city: "" }]
        : [{ id: "y", name: "red light  spies", city: "Leeds" }],
      error: null,
    });
    const matches = await DB.findExistingArtist("  RED light spies ");
    expect(calls.filter(c => c.rpc === "search_entities").map(c => c.args.p_entity_type).sort()).toEqual(["band", "solo_artist"]);
    expect(matches.map(m => [m.id, m.profile_type])).toEqual([[PID, "band"], ["y", "solo_artist"]]);
  });

  it("propagates lookup errors instead of reporting no match", async () => {
    rpcImpl = () => ({ data: null, error: { message: "search unavailable" } });
    await expect(DB.findExistingArtist("Kolumbia")).rejects.toThrow("search unavailable");
  });
});

describe("registerArtistAccount (registration decision)", () => {
  const reg = { band_name: "Kolumbia", city: "" };

  it("existing listing: routes to claim and never creates an account", async () => {
    const db = { findExistingArtist: vi.fn(async () => [{ id: PID, name: "KOLUMBIA" }]), signUp: vi.fn() };
    const out = await registerArtistAccount({ db, email: "a@x.test", password: "secret1", reg, profileType: "band" });
    expect(out.kind).toBe("existing");
    expect(out.match.id).toBe(PID);
    expect(db.signUp).not.toHaveBeenCalled();
  });

  it("duplicate lookup failure: fails closed without creating an account", async () => {
    const db = { findExistingArtist: vi.fn(async () => { throw new Error("network"); }), signUp: vi.fn() };
    const out = await registerArtistAccount({ db, email: "a@x.test", password: "secret1", reg, profileType: "band" });
    expect(out.kind).toBe("lookup_failed");
    expect(db.signUp).not.toHaveBeenCalled();
  });

  it("new artist: created outcome carries the persisted profile id", async () => {
    const db = { findExistingArtist: vi.fn(async () => []), signUp: vi.fn(async () => ({ user: { id: UID }, profile: { id: PID, band_name: "Kolumbia" } })) };
    const out = await registerArtistAccount({ db, email: "a@x.test", password: "secret1", reg, profileType: "band" });
    expect(out.kind).toBe("created");
    expect(out.result.profile.id).toBe(PID);
  });

  it("no profile returned: pending, never a fake editable profile", async () => {
    const db = { findExistingArtist: vi.fn(async () => []), signUp: vi.fn(async () => ({ user: { id: UID }, profile: { role: "band", band_name: "Kolumbia" } })) };
    const out = await registerArtistAccount({ db, email: "a@x.test", password: "secret1", reg, profileType: "band" });
    expect(out.kind).toBe("pending");
  });

  it("email confirmation required: confirm outcome", async () => {
    const db = { findExistingArtist: vi.fn(async () => []), signUp: vi.fn(async () => ({ user: { id: UID }, profile: null, needsConfirmation: true })) };
    const out = await registerArtistAccount({ db, email: "a@x.test", password: "secret1", reg, profileType: "solo_artist" });
    expect(out.kind).toBe("confirm");
  });
});

describe("DB.signUp (band / solo_artist)", () => {
  const reg = { band_name: "New Band", city: "Brighton", genre: "Indie Rock", bio: "", website: "", phone: "0700" };
  const withSession = () => ({ data: { user: { id: UID, user_metadata: { profile_type: "band" } }, session: { access_token: "t" } }, error: null });

  it("returns the trigger-created profile with its real id, saving details by id", async () => {
    signUpImpl = withSession;
    tableImpl = (table) => makeChain(table, (st) => {
      if (st.op === "select") return { data: [{ id: PID, user_id: UID, band_name: "New Band", band_slug: "new-band" }], error: null };
      return { data: [{ id: PID, user_id: UID, band_name: "New Band", band_slug: "new-band", ...st.payload }], error: null };
    });
    const { profile } = await DB.signUp("a@x.test", "secret1", reg, "band");
    expect(profile.id).toBe(PID);
    expect(profile.band_slug).toBe("new-band");
    expect(calls[0].args.options.data).toEqual({ band_name: "New Band", profile_type: "band" });
    const [read, update] = tableCalls();
    expect(read.eqs).toEqual([["user_id", UID]]);
    expect(update.op).toBe("update");
    expect(update.eqs).toEqual([["id", PID]]);
    // Only filled-in registration details; the trigger owns slug/status/ownership.
    expect(update.payload).toEqual({ city: "Brighton", genre: "Indie Rock", phone: "0700" });
    // No client-side slug regeneration (it used to overwrite the trigger's slug with "-2").
    expect(calls.some(c => c.rpc === "generate_band_slug")).toBe(false);
  });

  it("zero profile rows: returns a pending account and makes no update", async () => {
    signUpImpl = withSession;
    tableImpl = (table) => makeChain(table, () => ({ data: [], error: null }));
    const res = await DB.signUp("a@x.test", "secret1", reg, "band");
    expect(res.pending).toBe(true);
    expect(res.profile.pending).toBe(true);
    expect(res.profile.id).toBeUndefined();
    expect(tableCalls().some(c => c.op === "update")).toBe(false);
  });

  it("profile read error (e.g. RLS): surfaced, not treated as success", async () => {
    signUpImpl = withSession;
    tableImpl = (table) => makeChain(table, () => ({ data: null, error: { message: "permission denied for table profiles" } }));
    await expect(DB.signUp("a@x.test", "secret1", reg, "band")).rejects.toThrow(/couldn't load your profile.*permission denied/);
  });

  it("detail save rejected (zero rows / RLS): surfaced with guidance", async () => {
    signUpImpl = withSession;
    tableImpl = (table) => makeChain(table, (st) => st.op === "select"
      ? { data: [{ id: PID, user_id: UID }], error: null }
      : { data: [], error: null });
    await expect(DB.signUp("a@x.test", "secret1", reg, "band")).rejects.toThrow(/created, but some details didn't save/);
  });

  it("email confirmation required (no session): no database requests at all", async () => {
    signUpImpl = () => ({ data: { user: { id: UID }, session: null }, error: null });
    const res = await DB.signUp("a@x.test", "secret1", reg, "band");
    expect(res).toEqual({ user: { id: UID }, profile: null, needsConfirmation: true });
    expect(tableCalls()).toEqual([]);
  });

  it("auth error: thrown", async () => {
    signUpImpl = () => ({ data: null, error: { message: "User already registered" } });
    await expect(DB.signUp("a@x.test", "secret1", reg, "band")).rejects.toThrow("User already registered");
  });
});

describe("DB.buildAuthFromSession", () => {
  const session = { user: { id: UID, user_metadata: { profile_type: "band" } }, access_token: "tok" };

  it("owner profile resolves with its id", async () => {
    tableImpl = (table) => makeChain(table, () => ({ data: [{ id: PID, user_id: UID, profile_type: "band" }], error: null }));
    const res = await DB.buildAuthFromSession(session);
    expect(res.profile.id).toBe(PID);
    expect(res.token).toBe("tok");
  });

  it("profile permission error is surfaced, never mistaken for 'no profile'", async () => {
    tableImpl = (table) => makeChain(table, () => ({ data: null, error: { message: "permission denied" } }));
    await expect(DB.buildAuthFromSession(session)).rejects.toThrow(/couldn't load your profile/);
  });

  it("venue and role lookup errors are surfaced", async () => {
    tableImpl = (table) => makeChain(table, () => table === "profiles" ? { data: [], error: null } : { data: null, error: { message: "boom" } });
    await expect(DB.buildAuthFromSession(session)).rejects.toThrow(/couldn't load your venue/);
    tableImpl = (table) => makeChain(table, () => table === "user_roles" ? { data: null, error: { message: "boom" } } : { data: [], error: null });
    await expect(DB.buildAuthFromSession(session)).rejects.toThrow(/couldn't load your account roles/);
  });

  it("owned venue resolves as a venue profile", async () => {
    tableImpl = (table) => makeChain(table, () => table === "venues" ? { data: [{ id: VID, name: "The Wedgewood Rooms" }], error: null } : { data: [], error: null });
    const res = await DB.buildAuthFromSession(session);
    expect(res.profile).toMatchObject({ id: VID, profile_type: "venue", band_name: "The Wedgewood Rooms" });
  });

  it("assigned manager resolves the managed profile by id", async () => {
    tableImpl = (table) => makeChain(table, (st) => {
      if (table === "user_roles") return { data: [{ managed_entity_type: "band", managed_entity_id: PID }], error: null };
      if (table === "profiles" && st.single) return { data: { id: PID, band_name: "Managed Band" }, error: null };
      return { data: [], error: null };
    });
    const res = await DB.buildAuthFromSession(session);
    expect(res.profile.id).toBe(PID);
    const managed = tableCalls().find(c => c.table === "profiles" && c.single);
    expect(managed.eqs).toEqual([["id", PID]]);
    expect(tableCalls().find(c => c.table === "user_roles").likes).toEqual([["role", "%_manager"]]);
  });

  it("assigned venue manager resolves the managed venue", async () => {
    tableImpl = (table) => makeChain(table, (st) => {
      if (table === "user_roles") return { data: [{ managed_entity_type: "venue", managed_entity_id: VID }], error: null };
      if (table === "venues" && st.single) return { data: { id: VID, name: "Managed Venue" }, error: null };
      return { data: [], error: null };
    });
    const res = await DB.buildAuthFromSession(session);
    expect(res.profile).toMatchObject({ id: VID, profile_type: "venue" });
  });

  it("no linked entity: pending, with no id", async () => {
    tableImpl = (table) => makeChain(table, () => ({ data: [], error: null }));
    const res = await DB.buildAuthFromSession(session);
    expect(res.profile.pending).toBe(true);
    expect(res.profile.id).toBeUndefined();
    expect(res.profile.account_type).toBe("band");
  });
});

describe("profile / venue saves", () => {
  it("updateProfile refuses missing or invalid ids before any request", async () => {
    for (const bad of [undefined, "undefined", "", "not-a-uuid"]) {
      await expect(DB.updateProfile(bad, { bio: "x" })).rejects.toThrow(/isn't linked to a profile/);
    }
    expect(tableCalls()).toEqual([]);
  });

  it("updateProfile sends only allow-listed fields (protected fields filtered)", async () => {
    tableImpl = (table) => makeChain(table, (st) => ({ data: [{ id: PID, ...st.payload }], error: null }));
    await DB.updateProfile(PID, { bio: "hi", role: "admin", user_id: UID, claimed: true, verified: true, band_slug: "x", public_contacts_consent: true });
    const [u] = tableCalls();
    expect(u.eqs).toEqual([["id", PID]]);
    expect(u.payload).toEqual({ bio: "hi", public_contacts_consent: true });
  });

  it("updateProfile surfaces RLS zero-row results", async () => {
    tableImpl = (table) => makeChain(table, () => ({ data: [], error: null }));
    await expect(DB.updateProfile(PID, { bio: "x" })).rejects.toThrow(/permission/);
  });

  it("venue self-service save refuses invalid ids before any request", async () => {
    await expect(DB.updateVenueSelfService(undefined, { name: "x" })).rejects.toThrow(/isn't linked to a venue/);
    expect(tableCalls()).toEqual([]);
  });
});

describe("PendingAccountPanel", () => {
  it("offers claim and help, never an editor", () => {
    const html = renderToStaticMarkup(React.createElement(PendingAccountPanel, {
      user: { email: "band@x.test", user_metadata: { profile_type: "band", band_name: "Kolumbia" } },
      profile: pendingAccountProfile({ user_metadata: { profile_type: "band" } }),
    }));
    expect(html).toContain("NO LISTING LINKED TO THIS ACCOUNT YET");
    expect(html).toContain('href="/claim?q=Kolumbia"');
    expect(html).toContain("mailto:submissions@musicscenemagazine.co.uk");
    expect(html).not.toMatch(/SAVE|<input|<textarea/i);
  });

  it("venue/festival/promoter requests show review status rather than a claim link", () => {
    const html = renderToStaticMarkup(React.createElement(PendingAccountPanel, {
      user: { email: "p@x.test", user_metadata: { profile_type: "promoter", band_name: "Night Owls" } },
      profile: pendingAccountProfile({ user_metadata: { profile_type: "promoter" } }),
    }));
    expect(html).toContain("waiting for review by MSM");
    expect(html).not.toContain("/claim");
  });
});
