/**
 * On the page of a processing set: light frames that aren't in it, but point at the same place with the
 * same camera angle. For a mosaic, the panels around the set are found too.
 *
 * A panel counts when it overlaps the set, or another panel that counts. So a corner of a mosaic is found
 * through the panels between it and the set.
 */

const TIME_LIMITS = [[1, '1 day'], [7, '7 days'], [30, '30 days'], [60, '60 days'], [90, '90 days'], [365, '1 year']];
const MOSAICS = [[2, 'up to 2×2'], [3, 'up to 3×3'], [Infinity, 'any size']];

// Days from a date to the nearest of some others
const daysApart = (date, dates) => date ? Math.min(...dates.map(d => Math.round(Math.abs(new Date(d) - new Date(date)) / 86400000))) : Infinity;

const MatchingFrames = {
    props: ['setId'],
    emits: ['added', 'calibration'],

    data: () => ({ TIME_LIMITS, MOSAICS, dashDate, dashLights, SessionPages, result: null, loading: false, error: '',
                   mosaic: false, mosaicSize: 2, framing: '', overlap: 0.8, shared: 0.1, turned: 5, days: 0, sameRig: true, rig: '', solving: false,
                   without: [], ticked: [], over: null, adding: false, message: '' }),

    computed: {
        // Without a mosaic, only the set's own panel is wanted
        size() { return this.mosaic ? this.mosaicSize : 1; },

        // The framings of the set to compare with, with their numbers
        own() { return this.result.framings.map((f, i) => ({ ...f, i })).filter(f => this.framing === '' || f.i === this.framing); },
        dates() { return this.own.flatMap(f => f.dates); },

        // Each frame at the set's own place, with its best fit
        all() {
            return this.result.matches.map(m => {
                const fits = this.own.map(({ i }) => ({ ...m.fits[i], i })).map(fit => ({ ...fit, fails: {
                    overlap: fit.overlap < this.overlap,
                    turned: fit.turned > this.turned,
                    time: !this.inTime(m),
                    rig: !this.rightRig(m, [this.result.framings[fit.i]]),
                } })).sort((a, b) => this.count(a.fails) - this.count(b.fails) || b.overlap - a.overlap || a.turned - b.turned);
                return { ...m, fit: fits[0] };
            }).filter(m => m.fit.overlap > 0);
        },
        fitting() { return this.all.filter(m => !this.count(m.fit.fails)); },
        matches() { return this.withFilters(this.fitting); },
        rigs() { return [...new Set([...this.result.matches, ...this.result.panels].map(this.rigOf))].sort(); },

        reached() { return this.reach(this.size); },
        // The other panels in the order they were reached, with a letter each
        allPanels() {
            const matched = new Set(this.fitting.map(m => m.key));
            return [...this.reached].map(([index, from], i) => {
                const panel = this.result.panels[index];
                return { ...panel, index, from, letter: this.letter(i), sessions: panel.sessions.filter(s => this.inTime(s) && !matched.has(s.key)) };
            });
        },
        panels() { return this.allPanels.map(p => ({ ...p, sessions: this.withFilters(p.sessions) })).filter(p => p.sessions.length); },

        // The lines of the list: imaging sessions, or panels if a mosaic is wanted
        rows() {
            if (this.size === 1) return this.matches.map(m => ({ ...m, index: m.key, sessions: [m] }));
            const [first] = this.own;
            return (this.matches.length ? [{ index: 'own', camera: first.camera || [...new Set(this.matches.map(this.rigOf))].join(', '), telescope: first.telescope, exact: true, sessions: this.matches }] : []).concat(this.panels);
        },
        sessions() { return this.rows.flatMap(r => r.sessions); },
        chosen() { return !this.result ? [] : this.sessions.filter(s => this.ticked.includes(s.key)); },
        chosenPanels() { return this.size === 1 ? [] : this.panels.filter(p => p.sessions.some(s => this.ticked.includes(s.key))); },
        fileIds() { return this.chosen.flatMap(s => s.filters.flatMap(f => f.file_ids)); },
        filterNames() {
            const sessions = this.fitting.concat(this.allPanels.flatMap(p => p.sessions));
            return [...new Set(sessions.flatMap(s => s.filters.map(f => f.name)))].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
        },

        headline() {
            if (!this.rows.length) return this.size === 1 ? 'No matching frames' : 'No matching frames or panels';
            const count = this.size === 1 ? dashCount(this.matches.length, 'match', 'matches')
                : [this.matches.length && 'this set\'s panel', this.panels.length && dashCount(this.panels.length, 'other panel')].filter(Boolean).join(' and ');
            return `${count[0].toUpperCase()}${count.slice(1)}, ${this.total(this.sessions)}`;
        },
        // What one limit alone leaves out
        hidden() {
            const only = (key) => this.all.filter(m => m.fit.fails[key] && this.count(m.fit.fails) === 1).length;
            const hidden = { rig: only('rig'), turned: only('turned'), overlap: only('overlap'), time: only('time'), size: 0 };
            if (this.size > 1) {
                const all = this.reach(Infinity);
                hidden.size = all.size - this.reached.size;
                for (const [i, p] of this.result.panels.entries()) {
                    const beside = p.neighbours.filter(n => this.own.some(f => n.to === 'own' + f.i));
                    if (all.has(i) || !beside.length) continue;
                    hidden[!this.rightRig(p) ? 'rig' : !p.sessions.some(this.inTime) ? 'time' : beside.some(n => n.overlap >= this.shared) ? 'turned' : 'overlap']++;
                }
            }
            return [[hidden.rig, 'with other equipment'], [hidden.turned, `turned more than ${this.turned}°`], [hidden.overlap, 'with less overlap'],
                    [hidden.time, 'from another time'], [hidden.size, 'outside a mosaic of this size']].filter(([n]) => n).map(([n, why]) => `${n} ${why}`).join(', ');
        },

        // The part of the sky around the set and the frames that are shown
        map() {
            const own = this.own.filter(f => f.outline), others = this.size === 1 ? this.rows : this.panels;
            if (!own.length || !this.rows.length || others.some(m => !m.outline)) return null;
            const points = [...own, ...others].flatMap(f => f.outline);
            const [xs, ys] = [0, 1].map(k => points.map(p => p[k])), [left, top] = [Math.min(...xs), Math.min(...ys)];
            const [width, height] = [Math.max(...xs) - left, Math.max(...ys) - top], edge = Math.max(width, height) * 0.03;
            return { box: [left - edge, top - edge, width + 2 * edge, height + 2 * edge].join(' '), own, letters: Math.max(width, height) * 0.05,
                     // Small frames are on top of large ones, so that each can be reached
                     shapes: others.map(m => ({ ...m, middle: [0, 1].map(k => m.outline.reduce((sum, c) => sum + c[k], 0) / 4) }))
                         .sort((a, b) => outlineArea(b.outline) - outlineArea(a.outline)),
                     marked: this.over === 'own' ? own : others.filter(m => m.index === this.over) };
        },
    },

    template: `
        <section aria-label="Matching frames">
            <div class="flex items-center justify-between gap-3">
                <h4 class="text-sm font-semibold">Matching frames</h4>
                <button v-if="result || loading" type="button" class="dash-button small" :disabled="adding" @click="close">{{ chosen.length || loading ? 'Cancel' : 'Close' }}</button>
            </div>
            <p class="text-sm text-gray-600 mt-1">Light frames that aren't in this set, but point at the same place with the same camera angle. Tick Mosaic to find the panels around it too. The name of their target doesn't matter.</p>
            <div v-if="!result" class="match-limits">
                <button type="button" class="dash-button small" :disabled="loading" @click="search">{{ loading ? 'Searching…' : 'Find matching frames' }}</button>
                <span class="match-check">
                    <label class="match-check"><input v-model="mosaic" type="checkbox">Mosaic</label>
                    <select v-if="mosaic" v-model="mosaicSize" aria-label="Size of the mosaic"><option v-for="[n, name] in MOSAICS" :key="n" :value="n">{{ name }}</option></select>
                </span>
            </div>
            <p v-if="error" role="alert" class="mt-3 text-sm text-red-700">{{ error }}</p>

            <template v-if="result">
                <template v-if="!result.framings.length">
                    <p class="mt-3 text-sm">AstroCat doesn't know yet where this set points, so there is nothing to compare with.
                        <template v-if="!result.can_solve">Add a light frame to the set, or a picture to its <code>final</code> folder, and plate solve that.</template></p>
                    <button v-if="result.can_solve" type="button" class="dash-button small primary mt-3" :disabled="solving" @click="solve">{{ solving ? 'Solving, this can take a few minutes…' : 'Plate solve this set' }}</button>
                </template>
                <template v-else>
                    <p v-if="result.image" class="mt-3 text-sm">This set has no light frames to compare with, so its final image is used: <span class="break-all">{{ result.image }}</span>. Overlap is a part of the image or of the light frame, whichever is smaller.</p>
                    <div class="match-limits">
                        <span class="match-check">
                            <label class="match-check"><input v-model="mosaic" type="checkbox">Mosaic</label>
                            <select v-if="mosaic" v-model="mosaicSize" aria-label="Size of the mosaic"><option v-for="[n, name] in MOSAICS" :key="n" :value="n">{{ name }}</option></select>
                        </span>
                        <label v-if="result.framings.length > 1">Compare with
                            <select v-model="framing">
                                <option value="">Any framing of this set</option>
                                <option v-for="(f, i) in result.framings" :key="i" :value="i">{{ f.targets.join(', ') }} · {{ f.camera }} · {{ f.telescope }} · {{ f.rotation }}° ({{ f.lights }} lights)</option>
                            </select>
                        </label>
                        <label>{{ size === 1 ? 'Overlap' : 'Overlap in the same panel' }}
                            <select v-model.number="overlap"><option v-for="n in [0.95, 0.9, 0.8, 0.5, 0.25]" :key="n" :value="n">at least {{ Math.round(n * 100) }}%</option></select>
                        </label>
                        <label v-if="size > 1">Overlap between panels
                            <select v-model.number="shared"><option v-for="n in [0.05, 0.1, 0.15, 0.2, 0.3]" :key="n" :value="n">at least {{ Math.round(n * 100) }}%</option></select>
                        </label>
                        <label>Rotation
                            <select v-model.number="turned"><option v-for="n in [1, 2, 5, 10, 20]" :key="n" :value="n">within {{ n }}°</option><option :value="90">any</option></select>
                        </label>
                        <label v-if="!result.image">Taken
                            <select v-model.number="days"><option :value="0">any time</option><option v-for="[n, name] in TIME_LIMITS" :key="n" :value="n">within {{ name }}</option></select>
                        </label>
                        <label v-if="result.image">Equipment
                            <select v-model="rig"><option value="">any</option><option v-for="name in rigs" :key="name" :value="name">{{ name }}</option></select>
                        </label>
                        <label v-else class="match-check"><input v-model="sameRig" type="checkbox">Same camera and telescope</label>
                    </div>
                    <div v-if="filterNames.length > 1" class="flex flex-wrap items-center gap-x-5 text-sm">
                        <label v-for="name in filterNames" :key="name" class="add-choice"><input type="checkbox" :checked="!without.includes(name)" @change="useFilter(name, $event.target.checked)">{{ name }}</label>
                    </div>

                    <p class="text-sm mt-2" aria-live="polite">
                        <strong>{{ headline }}</strong>
                        <span v-if="hidden" class="text-gray-600"> · Not shown: {{ hidden }}</span>
                    </p>
                    <p v-if="result.unsolved" class="text-sm text-gray-600">{{ dashCount(result.unsolved, 'target') }} of your imaging sessions can't be compared yet, because their position isn't known.</p>

                    <div v-if="rows.length" class="flex flex-wrap gap-6 mt-2">
                        <div v-if="map" class="match-map" :class="{ mosaic: size > 1 }">
                            <svg class="sky-framings" :class="{ dimmed: map.marked.length }" :viewBox="map.box" role="img" aria-label="Map of the frames found around this set. North is up, east is left.">
                                <polygon v-for="m in map.shapes" :key="m.index" class="sky-framing" :points="m.outline.join(' ')" vector-effect="non-scaling-stroke" @mouseenter="over = m.index" @mouseleave="over = null" @click="tick(m.sessions, !allOf(m))"></polygon>
                                <polygon v-for="(m, i) in map.marked" :key="'marked' + i" class="sky-framing marked" :points="m.outline.join(' ')" vector-effect="non-scaling-stroke"></polygon>
                                <polygon v-for="f in map.own" :key="'own' + f.i" :points="f.outline.join(' ')" fill="none" stroke="#ffffff" stroke-dasharray="5 4" vector-effect="non-scaling-stroke" pointer-events="none"></polygon>
                                <template v-if="size > 1">
                                    <text v-for="m in map.shapes" :key="'letter' + m.index" :x="m.middle[0]" :y="m.middle[1]" :font-size="map.letters" :opacity="over === null || over === m.index ? 1 : 0.3" text-anchor="middle" dominant-baseline="central" fill="#fff" font-weight="700" pointer-events="none">{{ m.letter }}</text>
                                </template>
                            </svg>
                            <p class="text-xs text-gray-600 mt-1">North is up, east is left. The dashed line is {{ result.image ? 'the final image' : 'this set' }}.</p>
                        </div>
                        <div style="flex: 2 1 320px; min-width: 0">
                            <label v-if="rows.length > 1" class="add-choice text-sm font-semibold">
                                <input type="checkbox" :checked="chosen.length === sessions.length" :indeterminate.prop="chosen.length > 0 && chosen.length < sessions.length" @change="ticked = $event.target.checked ? sessions.map(s => s.key) : []">All
                            </label>
                            <ul class="text-sm">
                                <li v-for="r in rows" :key="r.index" class="match-row" :class="{ 'framing-marked': over === r.index }" @mouseenter="over = r.index" @mouseleave="over = null">
                                    <input :id="'match' + r.index" type="checkbox" :checked="allOf(r)" :indeterminate.prop="!allOf(r) && r.sessions.some(s => ticked.includes(s.key))" @change="tick(r.sessions, $event.target.checked)">
                                    <div style="min-width: 0; flex: 1">
                                        <label :for="'match' + r.index" class="cursor-pointer">
                                            <strong>{{ titleOf(r) }}</strong> · {{ [r.camera, r.telescope].filter(Boolean).join(' · ') }}
                                            <span class="block">{{ total(r.sessions) }} <span class="text-gray-600">({{ filtersOf(merged(r)) }})</span></span>
                                            <span class="block text-gray-600">{{ placeOf(r) }}<template v-if="!r.exact"> · approximate, from the position in the file headers</template></span>
                                            <span class="block text-gray-600">Quality: {{ qualityOf(merged(r)) }}</span>
                                        </label>
                                        <match-links v-if="size === 1" :session="r"></match-links>
                                        <details v-else>
                                            <summary class="cursor-pointer text-blue-600 py-1">{{ dashCount(r.sessions.length, 'imaging session') }}</summary>
                                            <div v-for="s in r.sessions" :key="s.key" class="flex gap-2 py-1">
                                                <input :id="'part' + s.key" type="checkbox" :checked="ticked.includes(s.key)" @change="tick([s], $event.target.checked)">
                                                <div style="min-width: 0">
                                                    <label :for="'part' + s.key" class="cursor-pointer">{{ s.date ? dashDate(s.date) : 'No date' }} · {{ total([s]) }} <span class="text-gray-600">({{ filtersOf(s) }})<template v-if="!result.image"> · {{ apartText(s) }}</template></span></label>
                                                    <match-links :session="s"></match-links>
                                                </div>
                                            </div>
                                        </details>
                                    </div>
                                </li>
                            </ul>
                        </div>
                    </div>
                </template>
                <p v-if="chosenPanels.length" class="mt-3 text-sm text-gray-600">Stack each panel separately, for example in a set of its own. In one set, WBPP stacks panels with the same filter together, unless a grouping keyword tells them apart.</p>
                <div class="flex flex-wrap items-center gap-3 mt-3 text-sm">
                    <strong v-if="chosen.length" aria-live="polite">{{ total(chosen) }}</strong>
                    <template v-if="rows.length">
                        <button type="button" class="dash-button small primary" :disabled="!chosen.length || adding" @click="add">{{ adding ? 'Adding…' : 'Add to this set' }}</button>
                        <button type="button" class="dash-button small" :disabled="!chosen.length || adding" @click="newSet">New set…</button>
                    </template>
                    <button type="button" class="dash-button small" :disabled="loading || adding" @click="search">{{ loading ? 'Searching…' : 'Search again' }}</button>
                    <button type="button" class="dash-button small" :disabled="adding" @click="close">{{ chosen.length || loading ? 'Cancel' : 'Close' }}</button>
                </div>
            </template>
            <p v-if="message" role="status" class="mt-3 text-sm">{{ message }} <button type="button" class="text-blue-600 hover:underline" @click="$emit('calibration')">Find their calibration frames</button></p>
        </section>
    `,

    components: {
        // The sets that a session's frames are in, and its page
        'match-links': {
            props: ['session'],
            data: () => ({ SessionPages }),
            template: `
                <div>
                    <span v-if="session.sets.length" class="block text-gray-600">Used in <template v-for="([id, name], i) in session.sets" :key="id">{{ i ? ', ' : '' }}<a class="text-blue-600 hover:underline" :href="SessionPages.address('processing-set', id)" :target="SessionPages.tabOf('processing-set')">{{ name }}</a></template></span>
                    <a class="text-blue-600 hover:underline" :href="SessionPages.address('imaging-session', session.session_id)" :target="SessionPages.tabOf('imaging-session')">Imaging session</a>
                </div>
            `,
        },
    },

    methods: {
        dashCount,
        count: (fails) => Object.values(fails).filter(Boolean).length,
        isSameRig: (a, b) => a.camera === b.camera && a.telescope === b.telescope,
        // A final image doesn't say what it was taken with, so any can be chosen for it
        rightRig(panel, own = this.own) {
            if (this.result.image) return !this.rig || this.rigOf(panel) === this.rig;
            return !this.sameRig || own.some(f => this.isSameRig(f, panel));
        },
        rigOf: ({ camera, telescope }) => [camera, telescope].filter(Boolean).join(' · '),
        inTime(session) { return !this.days || daysApart(session.date, this.dates) <= this.days; },
        withFilters(sessions) {
            return sessions.map(s => ({ ...s, filters: s.filters.filter(f => !this.without.includes(f.name)) })).filter(s => s.filters.length);
        },
        letter: (i) => (i >= 26 ? String.fromCharCode(64 + Math.floor(i / 26)) : '') + String.fromCharCode(65 + i % 26),

        // How each panel of a mosaic is reached: { panel: its neighbour with the largest overlap among those nearer to the set }
        reach(size) {
            const reached = new Map();
            if (size === 1) return reached;
            const { panels } = this.result;
            // The set can be any panel of the mosaic, so the others are up to size - 1 frames away
            const possible = panels.map(p => this.rightRig(p) && p.sessions.some(this.inTime)
                && this.own.some(f => p.away[f.i] !== null && p.away[f.i] <= size - 1));
            let last = this.own.map(f => 'own' + f.i);
            while (last.length) {
                const next = [];
                for (const [i, panel] of panels.entries()) {
                    if (reached.has(i) || !possible[i]) continue;
                    const [best] = panel.neighbours.filter(n => last.includes(n.to) && n.overlap >= this.shared && n.turned <= this.turned).sort((a, b) => b.overlap - a.overlap);
                    if (best) next.push([i, best]);
                }
                for (const [i, best] of next) reached.set(i, best);
                last = next.map(([i]) => i);
            }
            return reached;
        },

        titleOf(row) {
            const names = [...new Set(row.sessions.map(s => s.name))].join(', ');
            if (this.size === 1) return `${row.date ? dashDate(row.date) : 'No date'} · ${names}`;
            return `${row.index === 'own' ? 'This set\'s panel' : `Panel ${row.letter}`} · ${names}`;
        },
        placeOf(row) {
            if (this.size === 1) return `${Math.floor(row.fit.overlap * 100)}% overlap, turned ${row.fit.turned}°${this.result.image ? '' : `, ${this.apartText(row)}`}`;
            if (row.index === 'own') return `At least ${Math.floor(Math.min(...row.sessions.map(s => s.fit.overlap)) * 100)}% overlap with this set`;
            const beside = typeof row.from.to === 'string' ? 'this set' : `panel ${this.allPanels.find(p => p.index === row.from.to).letter}`;
            return `${row.direction} of this set · ${Math.floor(row.from.overlap * 100)}% overlap with ${beside}, turned ${row.from.turned}°`;
        },
        // From the nearest night of the set
        apartText({ date }) {
            const days = daysApart(date, this.dates);
            return !Number.isFinite(days) ? 'date unknown' : days ? `${dashCount(days, 'day')} apart` : 'same night';
        },
        filtersOf: ({ filters }) => filters.map(f => filters.length > 1 ? `${f.name} ${(f.seconds / 3600).toFixed(1)} h` : f.name).join(', '),
        // All sessions of a row as one, by filter
        merged({ sessions }) {
            const filters = {};
            for (const f of sessions.flatMap(s => s.filters)) {
                const sum = filters[f.name] ||= { name: f.name, seconds: 0, quality: [] };
                sum.seconds += f.seconds;
                sum.quality.push(...f.quality);
            }
            return { filters: Object.values(filters).sort((a, b) => b.seconds - a.seconds) };
        },
        // The middle frame's figures, as under Quality
        qualityOf({ filters }) {
            const frames = filters.flatMap(f => f.quality), measured = frames.filter(f => f.state !== 'waiting');
            if (!measured.length) return 'not measured yet';
            const middle = (name) => {
                const values = measured.map(f => f[name]).filter(v => v !== null).sort((a, b) => a - b), half = values.length / 2;
                return values.length ? (values[Math.ceil(half) - 1] + values[Math.floor(half)]) / 2 : null;
            };
            const q = Object.fromEntries(['pixels', 'size', 'eccentricity', 'signal'].map(name => [name, middle(name)]));
            const few = measured.filter(f => f.state === 'few stars').length, left = frames.length - measured.length;
            return [`${qualityText.size(q)} stars`, `eccentricity ${qualityText.eccentricity(q)}`, `signal ${qualityText.signal(q)}`,
                    `${measured.filter(f => f.flagged).length.toLocaleString()} of ${frames.length.toLocaleString()} flagged`,
                    few && `${few.toLocaleString()} with too few stars`, left && `${left.toLocaleString()} not measured yet`].filter(Boolean).join(' · ');
        },
        total(sessions) {
            const parts = sessions.flatMap(s => s.filters);
            return dashLights(parts.reduce((sum, f) => sum + f.file_ids.length, 0), parts.reduce((sum, f) => sum + f.seconds, 0));
        },

        allOf(row) { return row.sessions.every(s => this.ticked.includes(s.key)); },
        tick(sessions, on) {
            const keys = sessions.map(s => s.key);
            this.ticked = this.ticked.filter(k => !keys.includes(k)).concat(on ? keys : []);
        },
        useFilter(name, on) { this.without = this.without.filter(n => n !== name).concat(on ? [] : name); },

        // Back to the button, with nothing ticked and the limits as they were at first
        close() {
            this.request = (this.request || 0) + 1;  // ignore a reply that is still on its way
            Object.assign(this, this.$options.data());
        },

        async search() {
            const request = this.request = (this.request || 0) + 1;
            this.loading = true;
            this.error = '';
            try {
                const { data } = await ApiService.processingSessions.getMatchingFrames(this.setId);
                if (request !== this.request) return;
                if (this.framing !== '' && !data.framings[this.framing]) this.framing = '';
                Object.assign(this, { result: data, ticked: [], over: null });
                // An image is often cut, so ask for less at first
                if (data.image && this.overlap === 0.8) this.overlap = 0.5;
            } catch (error) {
                if (request === this.request) this.error = `Failed to search: ${error.response?.data?.detail || error.message}`;
            } finally {
                if (request === this.request) this.loading = false;
            }
        },

        // The astrometry server can take minutes, so ask now and then whether it's done
        async solve() {
            const request = this.request = (this.request || 0) + 1;
            this.solving = true;
            this.error = '';
            try {
                let { data } = await ApiService.processingSessions.solve(this.setId);
                while (data.state === 'solving' && request === this.request) {
                    await new Promise(done => setTimeout(done, 2000));
                    ({ data } = await ApiService.processingSessions.getSolve(this.setId));
                }
                if (request !== this.request) return;
                if (data.state === 'done') await this.search();
                else this.error = data.message || 'Solving stopped.';
            } catch (error) {
                if (request === this.request) this.error = error.response?.data?.detail || `Failed to solve: ${error.message}`;
            } finally {
                this.solving = false;
            }
        },

        async add() {
            this.adding = true;
            this.message = this.error = '';
            const added = this.total(this.chosen);
            try {
                await ApiService.processingSessions.addFiles(this.setId, this.fileIds);
            } catch (error) {
                this.error = `Failed to add the frames: ${error.response?.data?.detail || error.message}`;
                return;
            } finally {
                this.adding = false;
            }
            this.message = `Added ${added}.`;
            this.$emit('added');
            await this.search();
        },

        newSet() {
            const modals = this.$root.$refs.processingModals, panels = this.chosenPanels.map(p => p.letter).join(', ');
            const names = [...new Set(this.chosen.map(s => s.name))].join(', ');
            modals.newSessionFromFiles = { name: panels ? `${names} panel ${panels}` : names, notes: '' };
            this.$root.selectedFiles = this.fileIds;
            modals.showAddToNewModal = true;
        },
    },

    beforeUnmount() { this.request = (this.request || 0) + 1; },
};

window.MatchingFrames = MatchingFrames;
