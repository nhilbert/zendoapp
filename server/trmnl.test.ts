import { describe, expect, it } from 'vitest'
import { openDb } from './db.ts'
import { Repo } from './repo.ts'
import { createApp } from './app.ts'
import { TrmnlService, type TrmnlConfig } from './trmnl.ts'
import { esc, renderScreens, wrappedLines, type DisplayState } from './trmnl-screens.ts'
import { STORE_VERSION } from '../src/domain/migrations.ts'
import { DEFAULT_SETTINGS, type CalendarEvent, type PlanBlock, type Project, type Task } from '../src/domain/types.ts'

const TODAY = '2026-10-26' // a Monday
const stamp = '2026-10-01T08:00:00.000Z'
const project = (p: Partial<Project>): Project => ({ id: 'p', name: 'Projekt Nord', status: 'active', color: 'sage', createdAt: stamp, updatedAt: stamp, ...p })
const task = (t: Partial<Task>): Task => ({ id: 't', title: 'Task', projectId: null, status: 'todo', priority: 'normal', notes: [], order: 0, createdAt: stamp, updatedAt: stamp, ...t })
const event = (e: Partial<CalendarEvent>): CalendarEvent => ({ id: 'e', title: 'Jour fixe', date: TODAY, start: '09:00', end: '10:00', kind: 'online', source: 'manual', ...e })

const STATE: DisplayState = {
  projects: [project({}), project({ id: 'west', name: 'Projekt West' }), project({ id: 'home', name: 'Umzug', private: true })],
  tasks: [
    task({ id: 'offer', title: 'Angebot Nord', projectId: 'p', plannedDate: TODAY, plannedStart: '10:30', estimateMinutes: 60 }),
    task({ id: 'slides', title: 'Folien {{ prüfen }}', plannedDate: TODAY }),
    task({ id: 'done', title: 'Erledigt', plannedDate: TODAY, status: 'done' }),
    task({ id: 'invoice', title: 'Rechnung an Kunde C', dueDate: TODAY }),
    task({ id: 'call', title: 'Lieferant anrufen', status: 'next', plannedDate: '2026-10-24' }),
    task({ id: 'west-next', title: 'Interviewfragen', projectId: 'west', status: 'next' }),
    task({ id: 'secret', title: 'Wohnung besichtigen', projectId: 'home', plannedDate: TODAY }),
    task({ id: 'secret2', title: 'Arzt anrufen', private: true, plannedDate: TODAY }),
  ],
  events: [
    event({}),
    event({ id: 'coach', title: 'Coaching Frau B.', start: '13:00', end: '14:00', private: true }),
    event({ id: 'team', title: 'Abstimmung Team', start: '10:30', end: '11:00' }),
    event({ id: 'ws', title: 'Workshop Süd', date: '2026-10-28', start: '09:00', end: '17:00', kind: 'workshop' }),
  ],
  blocks: [
    { id: 'b1', date: TODAY, projectId: 'west', size: 0.5 },
    { id: 'b2', date: '2026-10-27', projectId: 'p', size: 0.25 },
    { id: 'b3', date: '2026-10-27', projectId: 'p', size: 0.5 },
    { id: 'b4', date: '2026-10-27', projectId: null, size: 0.25 },
    { id: 'b5', date: '2026-10-29', projectId: 'home', size: 0.5 },
  ] as PlanBlock[],
  settings: { ...DEFAULT_SETTINGS, locale: 'de', hidePrivate: true },
}

describe('TRMNL screens', () => {
  it('lists today’s open to-dos, deadlines and the week plan’s next steps, never private ones', () => {
    const { markup, markup_quadrant } = renderScreens('todos', STATE, TODAY, '08:15')
    for (const title of ['Angebot Nord', 'Rechnung an Kunde C', 'Lieferant anrufen', 'Liegengeblieben', 'Interviewfragen</span><span class="z-proj">Projekt West', 'Heute fällig', 'Aus dem Wochenplan', 'Stand 08:15', 'Montag, 26. Oktober']) expect(markup).toContain(title)
    for (const hidden of ['Erledigt', 'Wohnung', 'Arzt', 'Umzug']) expect(markup).not.toContain(hidden)
    expect(markup.indexOf('Angebot Nord')).toBeLessThan(markup.indexOf('Folien'))
    // TRMNL runs the markup through Liquid: braces from the data must not reach it
    expect(markup).toContain('Folien &#123;&#123; prüfen &#125;&#125;')
    expect(markup).not.toMatch(/\{\{|\{%/)
    expect(markup_quadrant).not.toContain('class="z-proj"')
  })

  it('a masked full-day workshop still takes the whole day', () => {
    const events = STATE.events.map((e) => (e.id === 'ws' ? { ...e, projectId: 'home' } : e))
    const week = (state: DisplayState) => renderScreens('week', state, TODAY, '08:15').markup
    const markup = week({ ...STATE, events })
    expect(markup).not.toContain('Workshop Süd')
    expect(markup.match(/zw-long/g)?.length).toBe(week(STATE).match(/zw-long/g)?.length)
  })

  it('time blocked for a private project counts in the week, without its name', () => {
    const left = (state: DisplayState) => renderScreens('week', state, TODAY, '08:15').markup.match(/[\d,]+ h unverplant/g)
    const visible = { ...STATE, settings: { ...STATE.settings, hidePrivate: false } }
    expect(left(STATE)).toEqual(left(visible))
    expect(left(STATE)).not.toEqual(left({ ...STATE, blocks: STATE.blocks.filter((b) => b.projectId !== 'home') }))
    expect(renderScreens('week', STATE, TODAY, '08:15').markup).not.toContain('Umzug')
  })

  it('shows private items when the app shows them', () => {
    const shown = { ...STATE, settings: { ...STATE.settings, hidePrivate: false } }
    const todos = renderScreens('todos', shown, TODAY, '08:15').markup
    for (const title of ['Wohnung besichtigen', 'Arzt anrufen']) expect(todos).toContain(title)
    const schedule = renderScreens('schedule', shown, TODAY, '12:00').markup
    expect(schedule).toContain('Coaching Frau B.')
    expect(schedule).not.toContain('Belegt')
    expect(renderScreens('week', shown, TODAY, '08:15').markup).toContain('Umzug')
  })

  it('cuts long lists and says how many more there are', () => {
    const many = { ...STATE, blocks: [], tasks: Array.from({ length: 20 }, (_, i) => task({ id: `t${i}`, title: `Aufgabe ${i}`, plannedDate: TODAY, order: i })) }
    const { markup_quadrant } = renderScreens('todos', many, TODAY, '08:15')
    expect(markup_quadrant).toContain('Aufgabe 3')
    expect(markup_quadrant).not.toContain('Aufgabe 4<')
    expect(markup_quadrant).toContain('+ 16 weitere')
  })

  it('draws the schedule with meetings, timed tasks and private appointments as busy', () => {
    const { markup, markup_quadrant } = renderScreens('schedule', STATE, TODAY, '12:00')
    expect(markup).toContain('Jour fixe')
    expect(markup).toContain('Belegt')
    expect(markup).not.toContain('Coaching')
    expect(markup).toContain('jetzt 12:00')
    // the task and the meeting at 10:30 overlap: side by side, half the width each
    expect(markup).toMatch(/class="z-task" style="[^"]*width:calc\(50% - 4px\)"><span class="z-t">Angebot Nord/)
    // from now on: the meetings of the morning are over
    expect(markup).toContain('1 h Termine · 1,5 h geplant · 3,5 h frei')
    expect(renderScreens('schedule', STATE, TODAY, '07:00').markup).toContain('2,5 h Termine · 1,5 h geplant · 6 h frei')
    expect(renderScreens('schedule', STATE, TODAY, '17:30').markup).toContain('0 h Termine · 1,5 h geplant · 1 h zu viel')
    // the short list shows what is still ahead
    expect(markup_quadrant).not.toContain('Jour fixe')
    expect(markup_quadrant).toContain('Belegt')
  })

  it('shows the next five work days: morning, afternoon, focus and what is left', () => {
    const days = (m: string) => [...m.matchAll(/class="zw-c zw-d[^"]*"><b>([^<]+)</g)].map((x) => x[1])
    const { markup, markup_quadrant } = renderScreens('week', STATE, TODAY, '08:15')
    expect(days(markup)).toEqual(['Mo 26.', 'Di 27.', 'Mi 28.', 'Do 29.', 'Fr 30.'])
    expect(markup).toContain('Vormittag')
    expect(markup).toContain('<b>09:00</b> Jour fixe')
    // the private appointment keeps its time, not its title, and sits in the afternoon
    expect(markup).toContain('<b>13:00</b> Belegt')
    expect(markup.indexOf('Jour fixe')).toBeLessThan(markup.indexOf('Belegt'))
    expect(markup).toContain('Projekt Nord <b>¾</b>')
    expect(markup).toContain('Routinen / Admin <b>¼</b>')
    // a full-day workshop takes morning and afternoon together
    expect(markup).toContain('<div class="zw-c zw-long"><div class="zw-e"><b>09:00–17:00</b> Workshop Süd')
    expect(markup).toContain('belegt')
    expect(markup).not.toContain('Umzug')
    expect(markup).toContain('KW 44')
    expect(days(markup_quadrant)).toHaveLength(3)
    expect(markup_quadrant).not.toContain('Vormittag')
    // Saturday and Sunday are skipped unless something is planned
    const friday = renderScreens('week', { ...STATE, blocks: [{ id: 'sun', date: '2026-11-01', projectId: 'p', size: 0.5 }] }, '2026-10-30', '08:15').markup
    expect(days(friday)).toEqual(['Fr 30.', 'So 1.', 'Mo 2.', 'Di 3.', 'Mi 4.'])
  })

  it('fits a crowded week without cutting any text', () => {
    const crowded = {
      ...STATE,
      events: Array.from({ length: 40 }, (_, i) =>
        event({ id: `m${i}`, title: `Besprechung mit einem recht langen Titel Nummer ${i}`, date: ['2026-10-26', '2026-10-27', '2026-10-29'][i % 3], start: `${String(8 + (i % 4)).padStart(2, '0')}:00`, end: `${String(9 + (i % 4)).padStart(2, '0')}:00` }),
      ),
    }
    const { markup } = renderScreens('week', crowded, TODAY, '08:15')
    expect(markup).toContain('weitere')
    expect(markup).not.toContain('…')
    // every title shown is shown whole
    for (const m of markup.matchAll(/Besprechung mit[^<]*/g)) expect(m[0]).toMatch(/Nummer \d+$/)
    // and the rows never ask for more height than the screen has (480 − title bar − padding)
    const rows = /grid-template-rows:24px ([^"]+)"/.exec(markup)![1].split(' ').map((x) => parseInt(x))
    expect(24 + rows.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(480 - 40 - 20)
  })

  it('estimates wrapped lines at word boundaries', () => {
    expect(wrappedLines('kurz', 200)).toBe(1)
    expect(wrappedLines('Vorbereitung Teamworkshop Nord', 150)).toBe(2)
    expect(wrappedLines('Führungskräfteentwicklungsprogramm', 100)).toBe(3)
  })

  it('escapes HTML and Liquid', () => {
    expect(esc(`<b>{% x %}</b> & "q"`)).toBe('&#60;b&#62;&#123;&#37; x &#37;&#125;&#60;/b&#62; &#38; &#34;q&#34;')
  })
})

describe('TRMNL plugin flow', () => {
  const setup = (cfg: Partial<TrmnlConfig> = {}) => {
    const db = openDb(':memory:')
    const repo = new Repo(db)
    repo.replaceAll({ version: STORE_VERSION, inbox: [], reviews: [], ...STATE, settings: STATE.settings } as never)
    const exchanged: string[] = []
    const fakeFetch = (async (_url: string, init: RequestInit) => {
      const code = new URLSearchParams(String(init.body)).get('code')!
      exchanged.push(code)
      return new Response(JSON.stringify(code === 'bad' ? { error: true, message: 'invalid code' } : { access_token: `token-${code}` }))
    }) as unknown as typeof fetch
    const trmnl = new TrmnlService(db, repo, { allowedUsers: [], accounts: [], fetch: fakeFetch, remoteAddress: () => '127.0.0.1', today: () => TODAY, now: () => '08:15', ...cfg })
    return { app: createApp({ repo, trmnl: trmnl.routes(), trmnlAdmin: trmnl.adminRoutes() }), exchanged, trmnl }
  }
  const host = { host: '127.0.0.1:5174' }
  const callback = 'https://trmnl.com/plugin_settings/new?playlist_item_id=7'
  const bearer = (t: string) => ({ authorization: `Bearer ${t}`, 'content-type': 'application/json' })
  const install = async (app: ReturnType<typeof setup>['app'], code: string, view: string, headers: Record<string, string> = host) => {
    const page = await app.request(`/trmnl/install?code=${code}&installation_callback_url=${encodeURIComponent(callback)}`, { headers })
    const request = /name="request" value="([^"]+)"/.exec(await page.text())?.[1] ?? ''
    return app.request('/trmnl/install', { method: 'POST', headers: { ...headers, 'content-type': 'application/x-www-form-urlencoded' }, body: `request=${request}&view=${view}` })
  }
  const markup = (app: ReturnType<typeof setup>['app'], token: string) => app.request('/trmnl/markup', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/x-www-form-urlencoded' }, body: 'user_uuid=u1' })

  it('installs, confirms, serves screens, switches the view and uninstalls', async () => {
    const { app, exchanged } = setup()
    const picked = await install(app, 'abc', 'schedule')
    expect(picked.status).toBe(302)
    expect(picked.headers.get('location')).toBe(callback)
    expect(exchanged).toEqual(['abc'])
    // no screen before TRMNL confirmed the installation
    expect((await markup(app, 'token-abc')).status).toBe(401)
    const ok = await app.request('/trmnl/installed', { method: 'POST', headers: bearer('token-abc'), body: JSON.stringify({ user: { email: 'n@example.de', uuid: 'u1', plugin_setting_id: 42 } }) })
    expect(ok.status).toBe(200)
    const screens = (await (await markup(app, 'token-abc')).json()) as Record<string, string>
    expect(Object.keys(screens).sort()).toEqual(['markup', 'markup_half_horizontal', 'markup_half_vertical', 'markup_quadrant'])
    expect(screens.markup).toContain('Zeitplan')
    expect((await markup(app, 'wrong')).status).toBe(401)

    const manage = await app.request('/trmnl/manage?uuid=u1&jwt=x', { headers: host })
    const manageHtml = await manage.text()
    expect(manageHtml).toContain('Zeigt jetzt: Zeitplan heute')
    const request = /name="request" value="([^"]+)"/.exec(manageHtml)![1]
    const saved = await app.request('/trmnl/manage', { method: 'POST', headers: { ...host, 'content-type': 'application/x-www-form-urlencoded' }, body: `request=${request}&view=week` })
    expect(await saved.text()).toContain('https://trmnl.com/plugin_settings/42/edit?force_refresh=true')
    expect(((await (await markup(app, 'token-abc')).json()) as Record<string, string>).markup).toContain('KW 44')

    expect((await app.request('/trmnl/uninstalled', { method: 'POST', headers: bearer('token-abc'), body: '{"user_uuid":"u1"}' })).status).toBe(200)
    expect((await markup(app, 'token-abc')).status).toBe(401)
  })


  it('requires a shared proxy secret on hosted TRMNL approval pages', async () => {
    const ctx = setup({ allowedUsers: ['owner@example.de'], userHeader: 'x-auth-request-email', proxySecret: 'shared-test-secret' })
    const headers = { ...host, 'x-auth-request-email': 'owner@example.de' }
    ctx.trmnl.arm('owner@example.de')
    const url = `/trmnl/install?code=abc&installation_callback_url=${encodeURIComponent(callback)}`
    expect((await ctx.app.request(url, { headers })).status).toBe(403)
    expect((await ctx.app.request(url, { headers: { ...headers, 'x-zendo-proxy-secret': 'bad' } })).status).toBe(403)
    expect((await ctx.app.request(url, { headers: { ...headers, 'x-zendo-proxy-secret': 'shared-test-secret' } })).status).toBe(200)
  })

  it('lets only the signed-in owner install, and only back to TRMNL', async () => {
    const hosted = setup({ allowedUsers: ['owner@example.de'], userHeader: 'x-auth-request-email' })
    expect((await hosted.app.request(`/trmnl/install?code=a&installation_callback_url=${encodeURIComponent(callback)}`, { headers: host })).status).toBe(403)
    const other = { ...host, 'x-auth-request-email': 'other@example.de' }
    expect((await hosted.app.request(`/trmnl/install?code=a&installation_callback_url=${encodeURIComponent(callback)}`, { headers: other })).status).toBe(403)
    hosted.trmnl.arm('owner@example.de')
    expect((await install(hosted.app, 'a', 'week', { ...host, 'x-auth-request-email': 'owner@example.de' })).status).toBe(302)

    const local = setup({ remoteAddress: () => '192.168.1.20' })
    expect((await local.app.request(`/trmnl/install?code=a&installation_callback_url=${encodeURIComponent(callback)}`, { headers: host })).status).toBe(403)
    const evil = setup()
    expect((await evil.app.request(`/trmnl/install?code=a&installation_callback_url=${encodeURIComponent('https://evil.example/trmnl.com')}`, { headers: host })).status).toBe(400)
    expect((await install(evil.app, 'bad', 'week')).status).toBe(502)
    expect((await install(evil.app, 'a', 'nonsense')).status).toBe(400)
  })

  describe('hosted, only after the owner started it in Settings', () => {
    const owner = { ...host, 'x-auth-request-email': 'owner@example.de' }
    const api = { ...owner, 'x-zendo': '1' }
    const hosted = () => setup({ allowedUsers: ['owner@example.de', 'second@example.de'], userHeader: 'x-auth-request-email' })
    const page = (app: ReturnType<typeof setup>['app'], headers = owner) => app.request(`/trmnl/install?code=a&installation_callback_url=${encodeURIComponent(callback)}`, { headers })
    const requestId = async (res: Response) => /name="request" value="([^"]+)"/.exec(await res.text())![1]
    const pick = (app: ReturnType<typeof setup>['app'], request: string, headers = owner) =>
      app.request('/trmnl/install', { method: 'POST', headers: { ...headers, 'content-type': 'application/x-www-form-urlencoded' }, body: `request=${request}&view=week` })

    it('shows no choice before that, and says what the page is for', async () => {
      const { app, exchanged } = hosted()
      const before = await page(app)
      expect(before.status).toBe(403)
      expect(await before.text()).not.toContain('name="request"')
      expect((await app.request('/api/trmnl/arm', { method: 'POST', headers: api })).status).toBe(200)
      const open = await page(app)
      expect(open.status).toBe(200)
      expect(await open.text()).toContain('nur weiter, wenn du die Installation gerade selbst')
      expect(exchanged).toEqual([])
    })

    it('one start is good for one installation', async () => {
      const { app, exchanged, trmnl } = hosted()
      trmnl.arm('owner@example.de')
      const [first, second] = [await requestId(await page(app)), await requestId(await page(app))]
      const answers = await Promise.all([pick(app, first), pick(app, second)])
      expect(answers.map((r) => r.status).sort()).toEqual([302, 403])
      expect(exchanged).toHaveLength(1)
      expect((await page(app)).status).toBe(403)
    })

    it('the choice counts only from the user who opened the page, once, and in time', async () => {
      const { app, exchanged, trmnl } = hosted()
      const second = { ...host, 'x-auth-request-email': 'second@example.de' }
      trmnl.arm('owner@example.de')
      trmnl.arm('second@example.de')
      // somebody else's page does not work for the owner, nor an invented request
      expect((await pick(app, await requestId(await page(app, second)))).status).toBe(403)
      expect((await pick(app, 'invented')).status).toBe(400)
      expect(exchanged).toEqual([])
      const id = await requestId(await page(app))
      const now = Date.now
      Date.now = () => now() + 11 * 60_000
      try {
        expect((await pick(app, id)).status).toBe(403)
      } finally {
        Date.now = now
      }
      expect(exchanged).toEqual([])
      trmnl.arm('owner@example.de')
      expect((await pick(app, id)).status).toBe(400) // used up by the attempt above
      const fresh = await requestId(await page(app))
      expect((await pick(app, fresh)).status).toBe(302)
      expect((await pick(app, fresh)).status).toBe(400)
    })

    it('starting it for an agent does not open it for a display', async () => {
      const { app } = hosted()
      expect((await app.request('/api/mcp/arm', { method: 'POST', headers: api })).status).toBe(404)
      expect((await page(app)).status).toBe(403)
    })
  })

  it('lists the displays for Settings and disconnects one of them', async () => {
    const { app } = setup()
    const api = { ...host, 'x-zendo': '1' }
    const list = async () => ((await (await app.request('/api/trmnl/connections', { headers: api })).json()) as { connections: { id: string }[] }).connections
    await install(app, 'one', 'week')
    await install(app, 'two', 'todos')
    await app.request('/trmnl/installed', { method: 'POST', headers: bearer('token-one'), body: JSON.stringify({ user: { email: 'N@example.de', uuid: 'u1' } }) })
    expect((await markup(app, 'token-one')).status).toBe(200)
    const all = await list()
    expect(all).toMatchObject([
      { view: 'week', user: 'local', account: 'n@example.de', active: true, lastUsedAt: expect.any(String) },
      { view: 'todos', user: 'local', account: null, active: false, lastUsedAt: null },
    ])
    expect((await app.request(`/api/trmnl/connections/${all[0].id}`, { method: 'DELETE', headers: host })).status).toBe(403)
    // through a proxy the request is no longer "a browser on this machine"
    expect((await app.request(`/api/trmnl/connections/${all[0].id}`, { method: 'DELETE', headers: { ...api, 'x-forwarded-for': '203.0.113.9' } })).status).toBe(403)
    expect(await (await app.request(`/api/trmnl/connections/${all[0].id}`, { method: 'DELETE', headers: api })).json()).toEqual({ ok: true })
    expect((await markup(app, 'token-one')).status).toBe(401)
    expect(await list()).toMatchObject([{ view: 'todos' }])
    expect(await (await app.request('/api/trmnl/connections/unknown', { method: 'DELETE', headers: api })).json()).toEqual({ ok: false })
  })

  it('refuses an installation completed by a foreign TRMNL account', async () => {
    const { app } = setup({ accounts: ['owner@example.de'] })
    await install(app, 'x', 'todos')
    const res = await app.request('/trmnl/installed', { method: 'POST', headers: bearer('token-x'), body: JSON.stringify({ user: { email: 'mallory@example.com', uuid: 'u9' } }) })
    expect(res.status).toBe(403)
    expect((await markup(app, 'token-x')).status).toBe(401)
    // even a later confirmation by the right account does not revive it
    expect((await app.request('/trmnl/installed', { method: 'POST', headers: bearer('token-x'), body: JSON.stringify({ user: { email: 'owner@example.de' } }) })).status).toBe(401)
  })
})


describe('DAY-11 TRMNL order', () => {
  const titles = (markup: string) => [...markup.matchAll(/class="z-tt">([^<]+)</g)].map((m) => m[1])
  it.each(['planned', 'overdue', 'due', 'blocks'] as const)('%s keeps high, normal, low order in every display size', (group) => {
    const priorities = ['low', 'normal', 'high'] as const
    const projects = priorities.map((id) => project({ id, name: id }))
    const tasks = priorities.map((priority) => task({ id: priority, title: priority, priority,
      ...(group === 'planned' ? { plannedDate: TODAY } : group === 'blocks' ? { projectId: priority, status: 'next' as const } : { dueDate: group === 'due' ? TODAY : '2026-10-25' }),
    }))
    tasks.splice(1, 0, task({ id: 'done', title: 'done', priority: 'high', plannedDate: TODAY, status: 'done' }))
    const state: DisplayState = { ...STATE, projects, tasks, events: [], blocks: group === 'blocks' ? priorities.map((id) => ({ id, projectId: id, date: TODAY, size: 0.25 })) : [] }
    for (const markup of Object.values(renderScreens('todos', state, TODAY, '08:15'))) {
      expect(titles(markup)).toEqual(['high', 'normal', 'low'])
    }
  })
  it('keeps timed tasks chronological ahead of untimed tasks in every display size', () => {
    const state = { ...STATE, projects: [], events: [], blocks: [], tasks: [
      task({ id: 'late', title: 'late', priority: 'high', plannedDate: TODAY, plannedStart: '14:00' }),
      task({ id: 'untimed', title: 'untimed', priority: 'high', plannedDate: TODAY }),
      task({ id: 'early', title: 'early', priority: 'low', plannedDate: TODAY, plannedStart: '09:00' }),
    ] }
    for (const markup of Object.values(renderScreens('todos', state, TODAY, '08:15'))) expect(titles(markup)).toEqual(['early', 'late', 'untimed'])
  })
})
