/**
 * How sharp, round and bright the stars in a target's light frames are
 * Used in the imaging session and processing set windows, and for the limits on the Configuration page
 */

const QUALITY_OPEN = 'astrocat-quality-open';
const FLAGGED_LISTED = 10;
const FLAG_NAMES = { size: 'large stars', eccentricity: 'stretched stars', signal: 'weak signal' };

const qualityText = {
    size: (f) => f.size !== null ? `${f.size.toFixed(1)}″` : f.pixels !== null ? `${f.pixels.toFixed(1)} px` : '–',
    eccentricity: (f) => f.eccentricity !== null ? f.eccentricity.toFixed(2) : '–',
    signal: (f) => f.signal !== null ? `${Math.round(f.signal)}%` : '–',
};

const FrameQuality = {
    components: { 'dash-switch': DashSwitch },
    props: ['quality', 'limits'],

    data() {
        return { open: localStorage.getItem(QUALITY_OPEN) === 'yes', figure: 'size', filter: '', near: null, listOpen: false, all: false,
                 width: 0, text: qualityText };
    },

    watch: {
        open(open) { localStorage.setItem(QUALITY_OPEN, open ? 'yes' : 'no'); },
        quality() { this.filter = ''; this.near = null; this.listOpen = false; this.all = false; },
        figure() { this.near = null; },
        filter() { this.near = null; },
    },

    computed: {
        headline() {
            const q = this.quality;
            if (!q.measured) return 'Not measured yet';
            const parts = [`${this.text.size(q)} stars`, `eccentricity ${this.text.eccentricity(q)}`, `${q.flagged.toLocaleString()} of ${q.frames.toLocaleString()} flagged`];
            return parts.join(' · ');
        },
        notes() {
            const q = this.quality, notes = [];
            if (q.measured < q.frames) notes.push(`${dashCount(q.frames - q.measured, 'frame')} not measured yet.`);
            if (q.few_stars) notes.push(`${dashCount(q.few_stars, 'frame')} with too few stars to measure.`);
            if (q.unreadable) notes.push(`${dashCount(q.unreadable, 'file')} could not be read.`);
            if (q.signal === null && q.measured) notes.push('There are too few comparable frames to rate the signal.');
            return notes.join(' ');
        },
        flagged() { return this.quality.frames_list.filter(f => f.flags.length); },
        listed() { return this.all ? this.flagged : this.flagged.slice(0, FLAGGED_LISTED); },

        // The graph. Frames are evenly spaced in the order they were taken
        value() { return { size: f => f.size, eccentricity: f => f.eccentricity, signal: f => f.signal }[this.figure]; },
        shown() { return this.quality.frames_list.filter(f => (!this.filter || f.filter === this.filter) && this.value(f) !== null); },
        limit() {
            if (this.figure === 'eccentricity') return this.limits.eccentricity;
            if (this.figure === 'signal') return this.limits.signal;
            const all = new Set(this.shown.map(f => f.size_limit?.toFixed(2)));
            return all.size === 1 && this.shown[0].size_limit ? this.shown[0].size_limit : null;
        },
        unit() { return { size: '″', signal: '%', eccentricity: '' }[this.figure]; },
        graphLabel() {
            const name = { size: 'Star size', signal: 'Signal', eccentricity: 'Eccentricity' }[this.figure];
            return `${name} of ${this.shown.length} frames in the order they were taken. ${this.points.filter(p => p.bad).length} are flagged for it.`;
        },
        size() { return { w: Math.max(this.width, 200), h: 210, left: 40, right: 12, top: 12, bottom: 30 }; },
        axis() {
            const values = this.shown.map(this.value).concat(this.limit ?? []);
            const most = Math.max(...values) * 1.05 || 1;
            const step = [0.1, 0.2, 0.25, 0.5, 1, 2, 5, 10, 20, 25, 50, 100, 200, 500].find(s => most / s <= 5) || most / 4;
            const ticks = [];
            for (let v = 0; v <= most + 1e-9; v += step) ticks.push(+v.toFixed(3));
            return { most, ticks };
        },
        points() {
            const { w, left, right } = this.size, across = w - left - right;
            return this.shown.map((f, i) => ({ f, x: left + across * (i + 0.5) / this.shown.length, y: this.y(this.value(f)), bad: f.flags.includes(this.figure) }));
        },
        nights() {
            const nights = [];
            for (const p of this.points) {
                if (nights.at(-1)?.date !== p.f.date) nights.push({ date: p.f.date, from: p.x, to: p.x });
                nights.at(-1).to = p.x;
            }
            // Dates are left out where they would run into each other
            let end = -Infinity;
            for (const [i, n] of nights.entries()) {
                n.line = i ? (nights[i - 1].to + n.from) / 2 : null;
                n.middle = Math.min(Math.max((n.from + n.to) / 2, this.size.left + 18), this.size.w - 24);
                n.label = n.date && n.middle - 24 > end ? new Date(`${n.date}T12:00:00`).toLocaleDateString('en', { month: 'short', day: 'numeric' }) : '';
                if (n.label) end = n.middle + 24;
            }
            return nights;
        },
        tip() {
            if (this.near === null || !this.points[this.near]) return null;
            const p = this.points[this.near];
            return { ...p, style: { left: `${Math.min(Math.max(p.x - 110, 0), this.size.w - 220)}px`, top: `${this.size.h + 4}px` } };
        },
    },

    template: `
        <section class="border border-gray-200 rounded-lg text-sm">
            <button type="button" class="flex flex-wrap items-center gap-x-3 gap-y-1 w-full text-left px-4 py-3" :aria-expanded="open" @click="open = !open">
                <strong>{{ open ? '▾' : '▸' }} Quality</strong><span class="text-gray-600">{{ headline }}</span>
            </button>
            <div v-if="open" class="quality-body">
                <div v-if="quality.measured" class="overflow-x-auto">
                    <table class="quality-table">
                        <thead><tr><th scope="col">Filter</th><th scope="col">Star size</th><th scope="col">Eccen&shy;tricity</th><th scope="col">Signal</th><th scope="col">Flagged</th></tr></thead>
                        <tbody>
                            <tr v-for="f in quality.filters" :key="f.name">
                                <th scope="row">{{ f.name }}</th>
                                <td :title="f.pixels !== null ? f.pixels.toFixed(1) + ' pixels' : null">{{ text.size(f) }}</td><td>{{ text.eccentricity(f) }}</td><td>{{ text.signal(f) }}</td>
                                <td>{{ f.flagged }} of {{ f.frames }}</td>
                            </tr>
                        </tbody>
                    </table>
                </div>
                <template v-if="quality.measured">
                    <p class="text-xs text-gray-600 mt-1">The middle frame of each filter. Eccentricity is 0 for round stars. Signal is compared with the best quarter of your frames of this target with the same equipment, filter and exposure.</p>
                </template>
                <p v-if="notes" class="text-gray-600 mt-2">{{ notes }}</p>

                <div v-if="quality.measured > 1" class="mt-4">
                    <div class="flex flex-wrap items-center gap-3">
                        <dash-switch v-model="figure" :options="[['size', 'Star size'], ['eccentricity', 'Eccentricity'], ['signal', 'Signal']]" label="Figure in the graph"></dash-switch>
                        <select v-if="quality.filters.length > 1" v-model="filter" aria-label="Filter in the graph" class="border border-gray-300 rounded px-2 py-2">
                            <option value="">All filters</option>
                            <option v-for="f in quality.filters" :key="f.name" :value="f.name">{{ f.name }}</option>
                        </select>
                    </div>
                    <div ref="graph" class="relative mt-2">
                        <p v-if="!shown.length" class="text-gray-600 py-6">There are no figures to show here.</p>
                        <svg v-else :width="size.w" :height="size.h" class="block" role="img" :aria-label="graphLabel" style="touch-action: pan-y" @pointermove="find" @pointerdown="find" @pointerleave="near = null">
                            <g v-for="v in axis.ticks" :key="v">
                                <line :x1="size.left" :x2="size.w - size.right" :y1="y(v)" :y2="y(v)" stroke="#e5e7eb"></line>
                                <text :x="size.left - 6" :y="y(v)" text-anchor="end" dominant-baseline="central" font-size="11" fill="#4b5563">{{ v }}{{ unit }}</text>
                            </g>
                            <g v-for="(n, i) in nights" :key="i">
                                <line v-if="n.line" :x1="n.line" :x2="n.line" :y1="size.top" :y2="size.h - size.bottom" stroke="#d1d5db"></line>
                                <text v-if="n.label" :x="n.middle" :y="size.h - 10" text-anchor="middle" font-size="11" fill="#4b5563">{{ n.label }}</text>
                            </g>
                            <line v-if="limit" :x1="size.left" :x2="size.w - size.right" :y1="y(limit)" :y2="y(limit)" stroke="#b45309" stroke-width="1.5" stroke-dasharray="5 4"></line>
                            <template v-for="p in points" :key="p.f.id">
                                <path v-if="p.bad" :d="'M' + p.x + ' ' + (p.y - 5) + 'l5 9h-10z'" fill="#b45309" stroke="#fff"></path>
                                <circle v-else :cx="p.x" :cy="p.y" r="3" fill="#257de0" fill-opacity="0.75"></circle>
                            </template>
                            <circle v-if="tip" :cx="tip.x" :cy="tip.y" r="7" fill="none" stroke="#1f2937" stroke-width="2"></circle>
                        </svg>
                        <div v-if="tip" class="quality-tip" :style="tip.style">
                            <strong class="block break-all">{{ tip.f.file }}</strong>
                            <span class="block">{{ when(tip.f) }}</span>
                            {{ text.size(tip.f) }} · {{ text.eccentricity(tip.f) }} · signal {{ text.signal(tip.f) }}
                            <span v-if="tip.f.flags.length" class="block font-semibold">{{ reasons(tip.f) }}</span>
                        </div>
                    </div>
                    <p v-if="shown.length" class="flex flex-wrap gap-x-4 text-xs text-gray-600">
                        <span><span style="color: #257de0">●</span> Frame</span>
                        <span><span style="color: #b45309">▲</span> Flagged for this</span>
                        <span v-if="limit"><span style="color: #b45309">- -</span> Limit</span>
                        <span v-else>Each filter and exposure has its own limit</span>
                    </p>
                </div>

                <div v-if="flagged.length" class="mt-4">
                    <button type="button" class="flex w-full text-left py-2 font-semibold" :aria-expanded="listOpen" @click="listOpen = !listOpen">{{ listOpen ? '▾' : '▸' }} Flagged frames ({{ flagged.length.toLocaleString() }})</button>
                    <template v-if="listOpen">
                    <p class="text-gray-600">Flags only point out frames to look at. Nothing is removed by itself.</p>
                    <ul>
                        <li v-for="f in listed" :key="f.id" class="py-2 border-b border-gray-100">
                            <span class="block break-all">{{ f.file }}</span>
                            <span class="text-gray-600">{{ when(f) }} · {{ text.size(f) }} · {{ text.eccentricity(f) }} · signal {{ text.signal(f) }} · <strong>{{ reasons(f) }}</strong></span>
                        </li>
                    </ul>
                    <button v-if="flagged.length > ${FLAGGED_LISTED}" type="button" class="dash-button small mt-2" :aria-expanded="all" @click="all = !all">{{ all ? 'Show fewer' : 'Show all ' + flagged.length.toLocaleString() }}</button>
                    </template>
                </div>
            </div>
        </section>
    `,

    methods: {
        y(v) { return this.size.h - this.size.bottom - (this.size.h - this.size.top - this.size.bottom) * v / this.axis.most; },
        find(event) {
            const x = event.clientX - event.currentTarget.getBoundingClientRect().left;
            const across = this.size.w - this.size.left - this.size.right;
            const i = Math.floor((x - this.size.left) / across * this.points.length);
            this.near = Math.min(Math.max(i, 0), this.points.length - 1);
        },
        when(f) {
            const time = f.taken ? new Date(f.taken).toLocaleTimeString('en', { hour: '2-digit', minute: '2-digit', hour12: false }) : '';
            return [f.date && dashDate(f.date), time, f.filter, `${f.exposure} s`].filter(Boolean).join(', ');
        },
        reasons(f) { const text = f.flags.map(flag => FLAG_NAMES[flag]).join(', '); return text[0].toUpperCase() + text.slice(1); },
        watchWidth() {
            this.observer?.disconnect();
            if (!this.$refs.graph) return;
            this.observer = new ResizeObserver(([entry]) => { this.width = entry.contentRect.width; });
            this.observer.observe(this.$refs.graph);
        },
    },

    mounted() { this.watchWidth(); },
    updated() { if (this.$refs.graph !== this.watched) { this.watched = this.$refs.graph; this.watchWidth(); } },
    beforeUnmount() { this.observer?.disconnect(); },
};

const QualitySettings = {
    data: () => ({ limits: null, counts: null, saving: false, message: '', error: '' }),

    // Counting goes through all frames, so it waits until this is on the screen
    mounted() {
        this.observer = new IntersectionObserver(([box]) => {
            clearTimeout(this.timer);
            // While the page loads, sections are only here until those above fill up
            if (box.isIntersecting) this.timer = setTimeout(() => {
                this.observer.disconnect();
                this.seen = true;
                this.preview();
            }, 700);
        });
        this.$watch(() => !!this.limits, () => this.observer.observe(this.$el));
    },
    beforeUnmount() { this.observer.disconnect(); clearTimeout(this.timer); },

    template: `
        <form class="bg-white rounded-lg shadow p-6" @submit.prevent="save">
            <h2 class="text-xl font-bold mb-1">Frame Quality</h2>
            <p class="text-sm text-gray-600 mb-4">The stars in new light frames are measured after an import. Frames past one of these limits are flagged in the session and set windows. Flags never remove anything. The best quarter is that of all your frames of the same target, equipment, filter and exposure.</p>
            <div v-if="limits" class="grid md:grid-cols-2 lg:grid-cols-4 gap-4">
                <label class="block text-sm font-medium text-gray-700">Stars larger than the best quarter by (%)
                    <input v-model.number="limits.size" type="number" min="1" max="1000" step="any" required class="w-full mt-1 px-3 py-2 border border-gray-300 rounded font-normal">
                </label>
                <label class="block text-sm font-medium text-gray-700">and by at least (arcseconds)
                    <input v-model.number="limits.size_arcsec" type="number" min="0" max="100" step="any" required class="w-full mt-1 px-3 py-2 border border-gray-300 rounded font-normal">
                </label>
                <label class="block text-sm font-medium text-gray-700">Eccentricity above
                    <input v-model.number="limits.eccentricity" type="number" min="0.01" max="1" step="any" required class="w-full mt-1 px-3 py-2 border border-gray-300 rounded font-normal">
                </label>
                <label class="block text-sm font-medium text-gray-700">Signal below (% of the best quarter)
                    <input v-model.number="limits.signal" type="number" min="0" max="100" step="any" required class="w-full mt-1 px-3 py-2 border border-gray-300 rounded font-normal">
                </label>
            </div>
            <p v-if="counts" class="text-sm text-gray-700 mt-4" aria-live="polite">{{ countText }}</p>
            <div class="flex flex-wrap items-center gap-3 mt-4">
                <button type="submit" class="dash-button primary" :disabled="saving || !limits">{{ saving ? 'Saving…' : 'Save' }}</button>
                <span class="text-sm" aria-live="polite"><span v-if="error" class="text-red-800">{{ error }}</span><span v-else class="text-gray-600">{{ message }}</span></span>
            </div>
        </form>
    `,

    computed: {
        countText() {
            const { measured, flagged, size, eccentricity, signal } = this.counts;
            if (!measured) return 'No frames are measured yet.';
            const share = (n) => `${n.toLocaleString()} (${Math.round(100 * n / measured)}%)`;
            return `These limits flag ${share(flagged)} of your ${measured.toLocaleString()} measured frames: large stars ${share(size)}, stretched stars ${share(eccentricity)}, weak signal ${share(signal)}.`;
        },
    },

    watch: {
        limits: { deep: true, handler() { this.message = ''; if (!this.seen) return; clearTimeout(this.timer); this.timer = setTimeout(this.preview, 500); } },
        '$root.activeTab': { immediate: true, handler(tab) { if (tab === 'configuration' && !this.limits) this.load(); } },
    },

    methods: {
        async load() {
            try {
                this.limits = (await ApiService.quality.getLimits()).data;
            } catch (e) {
                this.error = 'The limits could not be loaded.';
            }
        },
        async preview() {
            const request = this.request = (this.request || 0) + 1;
            try {
                const { data } = await ApiService.quality.previewLimits(this.limits);
                if (request === this.request) this.counts = data;
            } catch (e) {
                if (request === this.request) this.counts = null;  // a field is empty or out of range
            }
        },
        async save() {
            Object.assign(this, { saving: true, message: '', error: '' });
            try {
                await ApiService.quality.saveLimits(this.limits);
                this.message = 'Saved.';
            } catch (e) {
                this.error = 'The limits could not be saved.';
            } finally {
                this.saving = false;
            }
        },
    },

    beforeUnmount() { clearTimeout(this.timer); },
};
