/**
 * Sky map: the chart with a dot for each target, and the Sky map tab.
 */

const TARGET_STATES = {
    done: { label: 'Finished', fill: '#e76624' },
    processing: { label: 'Processing', fill: '#338ced' },
    new: { label: 'Unused', fill: 'transparent' },
};

const NEW_DATA = { label: 'New data', style: 'background: #ede9fe; color: #5b21b6' };
const NOT_USED = 'background: #ffedd5; color: #9a3412';

// The choices above the targets, as [value, text]
const targetFilters = (targets) => [['all', 'All'], ['done', 'Finished'], ['processing', 'Processing'], ['new', 'Unused'], ['recent', 'New data']]
    .map(([value, text]) => [value, `${text} ${targets.filter(t => inTargetFilter(t, value)).length}`]);

const inTargetFilter = (target, filter) => filter === 'all' || (filter === 'recent' ? target.new_sessions > 0 : target.state === filter);

const usedText = ({ hours, used_hours: used }) => used >= hours ? `${hours} h, all used` : `${used} of ${hours} h used`;

const dashDate = (iso) => new Date(`${iso}T12:00:00`).toLocaleDateString('en', { year: 'numeric', month: 'short', day: 'numeric' });

const dashAgo = (iso) => {
    const days = Math.round((Date.now() - new Date(`${iso}T12:00:00`)) / 864e5);
    if (days < 1) return 'today';
    if (days < 45) return `${days} d ago`;
    if (days < 700) return `${Math.round(days / 30.4)} mo ago`;
    return `${Math.round(days / 365)} y ago`;
};

const dashCount = (n, one, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

const SESSION_STATUS = {
    not_started: { label: 'Not Started', style: 'background: #f3f4f6; color: #1f2937' },
    in_progress: { label: 'In Progress', style: 'background: #dbeafe; color: #1e40af' },
    complete: { label: 'Complete', style: 'background: #dcfce7; color: #166534' },
};

// Buttons where one is chosen, such as All / Finished / Processing
// How much of the light frames, of a session or one of its targets, is in processing sets
const lightsUse = (lights, used) => {
    if (!used) return { label: 'Not used', style: NOT_USED };
    if (used < lights) return { label: `Partly used: ${used} of ${lights} lights`, style: 'background: #dbeafe; color: #1e40af' };
    return { label: 'Used', style: 'background: #dcfce7; color: #166534' };
};

const DashSwitch = {
    props: ['modelValue', 'options', 'label'],
    emits: ['update:modelValue'],
    template: `
        <div class="dash-switch" role="group" :aria-label="label">
            <button v-for="[value, text] in options" :key="value" type="button" :aria-pressed="modelValue === value"
                    @click="$emit('update:modelValue', value)">{{ text }}</button>
        </div>
    `,
};

const dashLights = (lights, seconds) => {
    const hours = seconds / 3600;
    return `${dashCount(lights, 'light')}, ${hours && hours < 0.1 ? Math.max(1, Math.round(seconds / 60)) + ' min' : hours.toFixed(1) + ' h'}`;
};

// A thumbnail, or a few words when there is none
// v changes when a picture does, so that it's fetched again
const thumbnailAddresses = (v) => {
    const session = id => encodeURIComponent(id);
    return {
        target: key => `/api/thumbnails/target?name=${encodeURIComponent(key)}&v=${v}`,
        imagingSession: (id, target) => `/api/thumbnails/imaging-session/${session(id)}?target=${encodeURIComponent(target)}`,
        processingSession: id => `/api/thumbnails/processing-session/${session(id)}?v=${v}`,
        finalImage: (id, file) => `/api/thumbnails/processing-session/${session(id)}?file=${encodeURIComponent(file)}`,
    };
};

const DashPicture = {
    props: ['src', 'alt', 'empty'],
    emits: ['ready', 'failed'],
    data: () => ({ failed: false }),
    watch: { src() { this.failed = false; } },
    template: `
        <span class="dash-picture">
            <img v-if="src && !failed" :src="src" :alt="alt" loading="lazy" @load="$emit('ready')" @error="failed = true; $emit('failed')">
            <template v-else>{{ empty || 'No image' }}</template>
        </span>
    `,
};

const SkyMap = {
    props: { targets: Array, selected: String, round: Boolean, names: Boolean, full: Boolean },
    emits: ['pick', 'point', 'empty', 'side'],

    data: () => ({ zoom: 1, width: 0, height: 0 }),

    computed: {
        aspect() { return this.round ? 1 : 2160 / 792; },
        // Width at which the whole sky fits
        fitWidth() {
            if (this.full) return Math.min(this.width, this.height * this.aspect);
            return this.round ? Math.min(this.width, 740) : this.width;
        },
        dots() {
            // Targets with the fewest hours come last, so they lie on top
            return this.targets.filter(t => t.ra !== null && t.dec >= -42)
                .sort((a, b) => b.hours - a.hours)
                .map((t, i) => {
                    const size = Math.round(9 + Math.sqrt(t.hours) * 1.35);
                    const on = t.key === this.selected;
                    const { x, y } = this.place(t);
                    return {
                        target: t, on, size,
                        style: { left: `${x}%`, top: `${y}%`, width: `${Math.max(24, size)}px`, height: `${Math.max(24, size)}px`, zIndex: on ? 99 : i + 1 },
                        fill: {
                            width: `${size}px`, height: `${size}px`, background: TARGET_STATES[t.state].fill,
                            border: `2px solid ${t.state === 'new' ? '#dfe7fa' : '#0b1020'}`,
                            boxShadow: on ? '0 0 0 3px #fff' : 'none',
                        },
                        named: on || this.zoom >= 2.5 || (this.names && i < 7),
                        label: `${t.name}, ${t.hours} hours, ${TARGET_STATES[t.state].label}`,
                    };
                });
        },
    },

    watch: {
        round() { this.zoom = 1; },
        selected() { this.$nextTick(this.findSide); },
        fitWidth() { this.$nextTick(this.findSide); },
    },

    template: `
        <div ref="box" class="sky-box" :style="{ minHeight: fitWidth / aspect + 'px' }">
            <div ref="scroll" class="sky-scroll" tabindex="0" role="region" aria-label="Sky map, scrolls when zoomed in"
                 @pointerdown="press" @pointermove="drag" @click="clickSky" @scroll="findSide">
                <div class="sky-chart" :style="{ width: fitWidth * zoom + 'px', height: fitWidth * zoom / aspect + 'px' }">
                    <img :src="'/static/assets/sky/' + (round ? 'round' : 'flat') + '.svg'" draggable="false"
                         alt="Star chart with constellations and the Milky Way">
                    <button v-for="dot in dots" :key="dot.target.key" type="button" class="sky-dot" :style="dot.style"
                            :aria-label="dot.label" :data-selected="dot.on" @click="$emit('pick', dot.target)"
                            @mouseenter="$emit('point', dot.target)" @focus="$emit('point', dot.target)">
                        <i :style="dot.fill"></i><span v-if="dot.named">{{ dot.target.name }}</span>
                    </button>
                </div>
            </div>
        </div>
    `,

    methods: {
        // Position on the star chart, in percent
        place(target) {
            if (this.round) {
                const r = (90 - target.dec) / 132 * 760, a = target.ra * Math.PI / 180;
                return { x: (800 - r * Math.sin(a)) / 16, y: (800 - r * Math.cos(a)) / 16 };
            }
            return { x: (1080 - ((target.ra + 180) % 360 - 180) * 6) / 21.6, y: (90 - target.dec) * 6 / 7.92 };
        },

        // Zooms on the middle of what is showing
        async zoomBy(factor) {
            const el = this.$refs.scroll;
            const zoom = Math.min(5, Math.max(1, this.zoom * factor));
            const change = zoom / this.zoom;
            const x = (el.scrollLeft + el.clientWidth / 2) * change;
            const y = (el.scrollTop + el.clientHeight / 2) * change;
            this.zoom = zoom;
            await this.$nextTick();
            el.scrollLeft = x - el.clientWidth / 2;
            el.scrollTop = y - el.clientHeight / 2;
            this.findSide();
        },

        reset() { this.zoom = 1; },
        focus() { this.$refs.scroll.focus({ preventScroll: true }); },

        // Which side of the map has room for the details
        findSide() {
            const dot = this.$el.querySelector('[data-selected="true"]');
            if (!dot) return;
            const d = dot.getBoundingClientRect(), m = this.$refs.scroll.getBoundingClientRect();
            if (m.width) this.$emit('side', d.left + d.width / 2 < m.left + m.width / 2 ? 'right' : 'left');
        },

        press(e) {
            const el = this.$refs.scroll;
            this.from = { x: e.clientX, y: e.clientY, left: el.scrollLeft, top: el.scrollTop, drag: e.pointerType === 'mouse' && !e.target.closest('button') };
        },
        drag(e) {
            if (!e.buttons || !this.from?.drag) return;
            this.$refs.scroll.scrollLeft = this.from.left - e.clientX + this.from.x;
            this.$refs.scroll.scrollTop = this.from.top - e.clientY + this.from.y;
        },
        clickSky(e) {
            const moved = this.from && Math.hypot(e.clientX - this.from.x, e.clientY - this.from.y) > 4;
            if (!e.target.closest('button') && !moved) this.$emit('empty');
        },
    },

    mounted() {
        this.observer = new ResizeObserver(() => {
            this.width = this.$refs.box.clientWidth;
            this.height = this.$refs.box.clientHeight;
        });
        this.observer.observe(this.$refs.box);
    },

    beforeUnmount() { this.observer.disconnect(); },
};

const SkyLegend = {
    template: `
        <div class="sky-legend">
            <span><i class="target-dot" style="background: #e76624"></i>Finished</span>
            <span><i class="target-dot" style="background: #338ced"></i>Processing</span>
            <span><i class="target-dot" style="border: 2px solid #6b7280"></i>Unused</span>
            <span>Bigger dot = more hours</span>
            <span><i style="width: 16px; border-top: 3px solid #d9b430"></i>Ecliptic, with the Sun's place each month</span>
            <span><i style="width: 16px; border-top: 3px solid #3fae8c"></i>Plane of the Milky Way</span>
        </div>
    `,
};

const SkyMapTab = {
    components: { 'sky-map': SkyMap, 'sky-legend': SkyLegend, 'dash-switch': DashSwitch, 'dash-picture': DashPicture },

    data: () => ({ filter: 'all', round: false, side: 'right', dashDate, usedText, NEW_DATA, SESSION_STATUS }),

    computed: {
        targets() { return this.$root.targets; },
        full() { return this.$root.skyFull; },
        shown() { return this.targets.filter(t => inTargetFilter(t, this.filter)); },
        selected() { return this.shown.find(t => t.key === this.$root.skySelected); },
        filters() { return targetFilters(this.targets); },
        stateLabel() { return TARGET_STATES[this.selected.state].label; },
        dates() {
            const { first, last } = this.selected;
            if (!first) return '';
            return first === last ? dashDate(first) : `${dashDate(first)} to ${dashDate(last)}`;
        },
        nights() { return dashCount(this.selected.nights, 'night'); },
        sessionsLabel() {
            const n = this.selected.imaging_sessions;
            return n === 1 ? 'Show its imaging session' : `Show its ${n} imaging sessions`;
        },
    },

    watch: {
        full() { this.$refs.map.reset(); },
        // A target opened from another page must not be hidden by the filter
        '$root.skySelected'(key) { if (key && !this.selected) this.filter = 'all'; },
    },

    template: `
        <div class="sky-page" :class="{ full }">
            <section class="sky-main bg-white rounded-lg shadow-md p-5">
                <div class="flex flex-wrap items-center justify-between gap-3 mb-3">
                    <h2 class="text-xl font-bold text-gray-800">Sky Map</h2>
                    <dash-switch v-model="round" :options="[[false, 'Flat'], [true, 'Round']]" label="Map shape"></dash-switch>
                    <dash-switch v-model="filter" :options="filters" label="Show targets"></dash-switch>
                    <div class="flex gap-2">
                        <button type="button" class="dash-button square" aria-label="Zoom out" @click="$refs.map.zoomBy(1 / 1.6)">−</button>
                        <button type="button" class="dash-button square" aria-label="Zoom in" @click="$refs.map.zoomBy(1.6)">+</button>
                        <button type="button" class="dash-button" @click="toggleFull">{{ full ? 'Exit full screen' : 'Full screen' }}</button>
                    </div>
                </div>
                <sky-map ref="map" :targets="shown" :selected="selected && selected.key" :round="round" :full="full" names
                         @pick="pick" @empty="close" @side="side = $event"></sky-map>
                <sky-legend class="mt-3"></sky-legend>
            </section>

            <section v-if="selected" class="sky-details bg-white rounded-lg shadow-md p-5" :class="side" aria-label="Target details">
                <div class="relative">
                    <dash-picture class="rounded-lg" :src="$root.thumbnail.target(selected.key)" :alt="'Image of ' + selected.name"></dash-picture>
                    <button type="button" class="dash-button absolute top-2 right-2" style="width: 36px; min-height: 36px; padding: 0; border-radius: 50%; font-size: 20px"
                            aria-label="Close details" title="Close" @click="close">×</button>
                </div>
                <h2 class="text-xl font-bold mt-3">{{ selected.name }}</h2>
                <p class="flex flex-wrap items-center gap-2 text-gray-600 mb-3">{{ stateLabel }}<span v-if="selected.new_sessions" class="dash-pill" :style="NEW_DATA.style">New data</span></p>
                <p><strong>{{ selected.hours }} h</strong> over {{ nights }}</p>
                <p class="text-sm text-gray-600">{{ dates }}</p>
                <p v-if="selected.used_hours" class="text-sm text-gray-600">{{ usedText(selected) }}</p>
                <button v-if="selected.ra !== null" type="button" class="dash-button w-full mt-3" @click="$root.openPlanner(selected)">When can I image it?</button>

                <h3 class="text-sm font-semibold mt-4 mb-1">Hours by filter</h3>
                <div v-for="filter in selected.filters" :key="filter.name" class="flex items-center text-sm py-1">
                    <span class="w-24 break-words">{{ filter.name }}</span>
                    <span class="hours-bar flex-1" aria-hidden="true"><i :style="{ width: filter.hours / Math.max(selected.filters[0].hours, 0.1) * 100 + '%' }"></i></span>
                    <span class="w-14 text-right text-gray-600">{{ filter.hours }} h</span>
                </div>

                <h3 class="text-sm font-semibold mt-4 mb-1">{{ selected.processing_sessions.length ? 'Processing sets (' + selected.processing_sessions.length + ')' : 'No processing set yet' }}</h3>
                <button v-for="ps in selected.processing_sessions" :key="ps.id" type="button" class="dash-button small w-full mb-2 py-1 text-left"
                        style="justify-content: space-between; gap: 8px" @click="$root.viewProcessingSession(ps.id)">
                    <span class="min-w-0">{{ ps.name }}</span>
                    <span class="dash-pill" :style="SESSION_STATUS[ps.status]?.style">{{ SESSION_STATUS[ps.status]?.label || ps.status }}</span>
                </button>

                <h3 class="text-sm font-semibold mt-3 mb-1">Imaging sessions</h3>
                <button type="button" class="dash-button w-full" @click="$root.showImagingSessionsOf(selected.key)">{{ sessionsLabel }}</button>
            </section>
        </div>
    `,

    methods: {
        pick(target) {
            if (this.selected?.key === target.key) this.close();
            else this.$root.skySelected = target.key;
        },
        close() {
            this.$root.skySelected = null;
            this.$refs.map.focus();
        },
        toggleFull() {
            this.$root.skyFull = !this.full;
            if (this.full) this.$root.skySelected = null;
        },
        onKey(e) {
            // Session windows on top of the map close themselves
            if (e.key !== 'Escape' || this.$root.activeTab !== 'sky-map' || document.querySelector('.fixed.inset-0')) return;
            if (this.selected) this.close();
            else if (this.full) this.$root.skyFull = false;
        },
    },

    // Capture, so this runs before an open window has closed itself
    mounted() { window.addEventListener('keydown', this.onKey, true); },
    beforeUnmount() { window.removeEventListener('keydown', this.onKey, true); },
};
