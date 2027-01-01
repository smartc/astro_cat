/**
 * The two charts of the planner: hours in each night of a year, and altitudes in one night.
 */

const PLANNER = { clear: '#1f3a5f', moon: '#8494a8', pale: '#c3cedc', grid: '#e5e7eb', axis: '#6b7280', limit: '#4b5563', dark: '#9ca3af', ground: '#e0d8c8' };

// Beside the pointed place, and never outside the chart
const TIP_WIDTH = 230;
const plannerTip = (x, width) => {
    const left = x > width / 2 ? x - 12 - TIP_WIDTH : x + 12;
    return { width: `${TIP_WIDTH}px`, left: `${Math.max(0, Math.min(width - TIP_WIDTH, left))}px` };
};

// Sky survey picture around a position, with the sides in arcminutes
const plannerPicture = ({ ra, dec }, width, height) => `/api/planner/picture?ra=${ra}&dec=${dec}&width=${width.toFixed(1)}&height=${height.toFixed(1)}`;

// Aladin Lite at a position in degrees, with the width to show in degrees too
const aladinAddress = (ra, dec, width) => 'https://aladin.cds.unistra.fr/AladinLite/?' + new URLSearchParams({
    target: `${ra.toFixed(5)} ${dec < 0 ? '' : '+'}${dec.toFixed(5)}`, fov: Math.max(0.5, width).toFixed(2), survey: 'P/DSS2/color' });

const plannerHours = (hours) => {
    const minutes = Math.round(hours * 60);
    if (minutes < 60) return `${minutes} min`;
    return minutes % 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${minutes / 60} h`;
};

const plannerDay = (iso, options = { month: 'short', day: 'numeric' }) => new Date(`${iso}T12:00:00`).toLocaleDateString('en', options);

// The server writes times by the clock at the site, such as 2026-12-29T19:40:00-06:00
const plannerDirection = (azimuth) => ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'][Math.round(azimuth / 45) % 8];

const plannerTime = (iso) => iso.slice(11, 16);

// Keeps the width of the chart in step with its box, so the text keeps its size
const plannerWidth = {
    data: () => ({ width: 0 }),
    mounted() {
        this.observer = new ResizeObserver(([box]) => { this.width = Math.floor(box.contentRect.width); });
        this.observer.observe(this.$el);
    },
    beforeUnmount() { this.observer.disconnect(); },
};

const SeasonChart = {
    mixins: [plannerWidth],
    props: { nights: Array, limit: Number, selected: String },
    emits: ['pick'],

    data: () => ({ PLANNER, plannerHours, pointed: null, height: 260, left: 34, right: 8, top: 22, bottom: 24 }),

    computed: {
        most() { return Math.max(4, Math.ceil(Math.max(...this.nights.map(n => n.dark), this.limit) / 2) * 2); },
        step() { return (this.width - this.left - this.right) / this.nights.length; },
        ticks() { return Array.from({ length: this.most / 2 + 1 }, (_, i) => i * 2); },
        months() {
            const starts = this.nights.map((n, i) => [n.date, i]).filter(([d]) => d.endsWith('-01'));
            const every = this.width < 520 ? 2 : 1;
            return starts.map(([d, i], n) => ({ x: this.x(i), text: n % every ? '' : plannerDay(d, { month: 'short' }), year: d.slice(5, 7) === '01' ? d.slice(0, 4) : '' }));
        },
        clear() { return this.area(n => 0, n => n.clear); },
        moonlit() { return this.area(n => n.clear, n => n.clear + n.moonlit); },
        dark() { return this.nights.map((n, i) => `${i ? 'L' : 'M'}${this.x(i)} ${this.y(n.dark)}H${this.x(i + 1)}`).join(''); },
        chosen() { return this.nights.findIndex(n => n.date === this.selected); },
        shown() { return this.pointed === null ? null : this.nights[this.pointed]; },
        tip() { return plannerTip(this.x(this.pointed + 0.5), this.width); },
    },

    methods: {
        plannerDay,
        x(i) { return +(this.left + i * this.step).toFixed(2); },
        y(hours) { return +(this.top + (1 - hours / this.most) * (this.height - this.top - this.bottom)).toFixed(2); },
        // One column for each night, drawn as one shape for each stretch of nights
        area(from, to) {
            let path = '';
            for (let i = 0; i < this.nights.length; i++) {
                const n = this.nights[i];
                if (to(n) > from(n)) path += `M${this.x(i)} ${this.y(from(n))}V${this.y(to(n))}H${this.x(i + 1)}V${this.y(from(n))}Z`;
            }
            return path;
        },
        at(event) {
            const i = Math.floor((event.clientX - this.$el.getBoundingClientRect().left - this.left) / this.step);
            return Math.min(this.nights.length - 1, Math.max(0, i));
        },
        onKey(event) {
            const by = { ArrowLeft: -1, ArrowRight: 1, PageUp: -30, PageDown: 30 }[event.key];
            if (!by) return;
            event.preventDefault();
            const i = Math.min(this.nights.length - 1, Math.max(0, this.chosen + by));
            this.$emit('pick', this.nights[i].date);
        },
    },

    template: `
        <div class="planner-chart" :style="{ height: height + 'px' }" tabindex="0" role="group"
             aria-label="Hours in each night of the year. The arrow keys choose another night." @keydown="onKey">
            <svg v-if="width" :width="width" :height="height" aria-hidden="true" @pointermove="pointed = at($event)" @pointerleave="pointed = null"
                 @click="$emit('pick', nights[at($event)].date)">
                <g v-for="tick in ticks" :key="tick">
                    <line :x1="left" :x2="width - right" :y1="y(tick)" :y2="y(tick)" :stroke="tick ? PLANNER.grid : PLANNER.dark"/>
                    <text :x="left - 6" :y="y(tick) + 4" text-anchor="end">{{ tick }}{{ tick === most ? ' h' : '' }}</text>
                </g>
                <g v-for="month in months" :key="month.x">
                    <line :x1="month.x" :x2="month.x" :y1="height - bottom" :y2="height - bottom + 5" :stroke="PLANNER.dark"/>
                    <text :x="month.x + 3" :y="height - 6">{{ month.text }}</text>
                </g>
                <path :d="clear" :fill="PLANNER.clear" shape-rendering="crispEdges"/>
                <path :d="moonlit" :fill="PLANNER.moon" shape-rendering="crispEdges"/>
                <path :d="dark" fill="none" :stroke="PLANNER.dark" stroke-width="2"/>
                <line v-if="limit" :x1="left" :x2="width - right" :y1="y(limit)" :y2="y(limit)" stroke="#fff" stroke-width="1.5"/>
                <line v-if="limit" :x1="left" :x2="width - right" :y1="y(limit)" :y2="y(limit)" :stroke="PLANNER.limit" stroke-width="1.5" stroke-dasharray="6 4"/>
                <g v-if="chosen >= 0">
                    <line :x1="x(chosen + 0.5)" :x2="x(chosen + 0.5)" :y1="top - 4" :y2="height - bottom" stroke="#111827" stroke-width="2"/>
                    <text class="chosen" :x="Math.min(width - right - 22, Math.max(left + 22, x(chosen + 0.5)))" :y="top - 8" text-anchor="middle">{{ plannerDay(selected) }}</text>
                </g>
                <line v-if="shown" :x1="x(pointed + 0.5)" :x2="x(pointed + 0.5)" :y1="top" :y2="height - bottom" :stroke="PLANNER.axis"/>
            </svg>
            <div v-if="shown" class="planner-tip" :style="tip">
                <strong>{{ plannerDay(shown.date, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }) }}</strong>
                <span><i :style="{ background: PLANNER.clear }"></i>{{ plannerHours(shown.clear) }} usable</span>
                <span><i :style="{ background: PLANNER.moon }"></i>{{ plannerHours(shown.moonlit) }} moon too close</span>
                <span><i class="line" :style="{ background: PLANNER.dark }"></i>{{ plannerHours(shown.dark) }} of darkness</span>
                <span v-if="shown.highest !== null">{{ shown.highest > 0 ? 'Highest ' + shown.highest + '°' : 'Below the horizon' }}, moon {{ shown.moon }}% lit</span>
            </div>
        </div>
    `,
};

const NightChart = {
    mixins: [plannerWidth],
    props: { night: Object, limit: Number, name: String, forecast: Object },

    data: () => ({ PLANNER, pointed: null, height: 280, right: 10, top: 12, bottom: 24 }),

    computed: {
        left() { return this.strip.length ? 58 : 34; },
        // The hours of the forecast in this night, in a row for each value below the chart
        strip() {
            if (!this.forecast) return [];
            const hours = this.forecast.hours.filter(h => Date.parse(h.time) + 18e5 > this.span[0] && Date.parse(h.time) - 18e5 < this.span[1]);
            if (!hours.length) return [];
            return [['Score', h => h.dark ? FORECAST_SCORE[h.quality] : null], ['Cloud', h => h.cloud === null ? null : FORECAST_CLOUD[Math.round((100 - h.cloud) / 10)]], ['Transp.', h => FORECAST_FIVE[h.transparency]], ['Seeing', h => FORECAST_FIVE[h.seeing]]]
                .map(([name, color], row) => ({ name, y: this.height + 6 + row * 19, cells: hours.map(h => ({ time: Date.parse(h.time), color: color(h) || 'none' })) }));
        },
        full() { return this.height + (this.strip.length ? 83 : 0); },
        times() { return this.night.times.map(t => Date.parse(t)); },
        span() { return [this.times[0], this.times[this.times.length - 1]]; },
        // Dusk to dawn, a little darker for each stage
        shades() {
            const { civil, nautical, astronomical } = this.night.twilight;
            return [civil, nautical, astronomical].flat().map(([a, b]) => this.box(a, b));
        },
        hours() {
            const all = this.night.times.map((iso, i) => ({ text: plannerTime(iso), at: this.times[i] })).filter(({ text }) => text.endsWith(':00'));
            const every = Math.ceil(all.length / Math.max(2, Math.floor((this.width - this.left) / 58)));
            return all.filter((_, i) => i % every === 0);
        },
        target() { return this.line(this.night.target); },
        moon() { return this.line(this.night.moon); },
        // What is in the way in the direction of the target
        ground() {
            const { horizon } = this.night, last = this.times.length - 1;
            return horizon && `M${this.x(this.times[0])} ${this.y(0)}${horizon.map((a, i) => `L${this.x(this.times[i])} ${this.y(Math.max(0, a))}`).join('')}L${this.x(this.times[last])} ${this.y(0)}Z`;
        },
        lowest() { return this.night.lowest && this.line(this.night.lowest); },
        usable() { return this.spans(this.night.clear); },
        shown() { return this.pointed === null ? null : { time: plannerTime(this.night.times[this.pointed]), target: this.night.target[this.pointed], direction: plannerDirection(this.night.azimuth[this.pointed]), horizon: this.night.horizon?.[this.pointed], moon: this.night.moon[this.pointed], hour: this.strip.length ? forecastAt(this.forecast, this.times[this.pointed]) : null }; },
        tip() { return plannerTip(this.x(this.times[this.pointed]), this.width); },
    },

    methods: {
        x(time) { return +(this.left + (time - this.span[0]) / (this.span[1] - this.span[0]) * (this.width - this.left - this.right)).toFixed(1); },
        y(altitude) { return +(this.top + (1 - altitude / 90) * (this.height - this.top - this.bottom)).toFixed(1); },
        box(a, b) {
            const from = this.x(Math.max(this.span[0], Date.parse(a))), to = this.x(Math.min(this.span[1], Date.parse(b)));
            return { x: from, width: Math.max(0, to - from) };
        },
        cell(time) {
            const from = this.x(Math.max(this.span[0], time - 18e5)), to = this.x(Math.min(this.span[1], time + 18e5));
            return { x: from, width: Math.max(0, to - from - 1) };
        },
        level(value) { return FORECAST_LEVELS[value] ?? 'unknown'; },
        // Only what is above the horizon
        line(altitudes) {
            let path = '', down = true;
            altitudes.forEach((a, i) => {
                if (a >= 0) path += `${down ? 'M' : 'L'}${this.x(this.times[i])} ${this.y(a)}`;
                down = a < 0;
            });
            return path;
        },
        spans(list) {
            return list.map(([a, b]) => this.night.target.map((altitude, i) => [this.times[i], altitude])
                .filter(([t]) => t >= Date.parse(a) && t <= Date.parse(b))
                .map(([t, altitude], i) => `${i ? 'L' : 'M'}${this.x(t)} ${this.y(altitude)}`).join('')).join('');
        },
        point(event) {
            const share = (event.clientX - this.$el.getBoundingClientRect().left - this.left) / (this.width - this.left - this.right);
            this.pointed = Math.min(this.times.length - 1, Math.max(0, Math.round(share * (this.times.length - 1))));
        },
    },

    template: `
        <div class="planner-chart" :style="{ height: full + 'px' }" role="img" :aria-label="'Altitude of ' + name + ' and the moon from sunset to sunrise'">
            <svg v-if="width && times.length > 1" :width="width" :height="full" @pointermove="point" @pointerleave="pointed = null">
                <rect v-for="(shade, i) in shades" :key="i" :x="shade.x" :width="shade.width" :y="top" :height="height - top - bottom" fill="#1f3a5f" fill-opacity="0.05"/>
                <path v-if="ground" :d="ground" :fill="PLANNER.ground"/>
                <g v-for="tick in [0, 30, 60, 90]" :key="tick">
                    <line :x1="left" :x2="width - right" :y1="y(tick)" :y2="y(tick)" :stroke="tick ? '#d1d5db' : PLANNER.dark"/>
                    <text :x="left - 6" :y="y(tick) + 4" text-anchor="end">{{ tick }}°</text>
                </g>
                <g v-for="hour in hours" :key="hour.at">
                    <line :x1="x(hour.at)" :x2="x(hour.at)" :y1="height - bottom" :y2="height - bottom + 5" :stroke="PLANNER.dark"/>
                    <text :x="x(hour.at)" :y="height - 6" text-anchor="middle">{{ hour.text }}</text>
                </g>
                <path v-if="lowest" :d="lowest" fill="none" :stroke="PLANNER.limit" stroke-width="1.5" stroke-dasharray="6 4"/>
                <line v-else-if="limit" :x1="left" :x2="width - right" :y1="y(limit)" :y2="y(limit)" :stroke="PLANNER.limit" stroke-width="1.5" stroke-dasharray="6 4"/>
                <path :d="moon" fill="none" :stroke="PLANNER.moon" stroke-width="2" stroke-linejoin="round"/>
                <path :d="target" fill="none" :stroke="PLANNER.clear" stroke-width="2" stroke-linejoin="round"/>
                <path :d="usable" fill="none" :stroke="PLANNER.clear" stroke-width="7" stroke-linejoin="round"/>
                <g v-for="row in strip" :key="row.name">
                    <text :x="left - 6" :y="row.y + 13" text-anchor="end">{{ row.name }}</text>
                    <rect v-for="c in row.cells" :key="c.time" v-bind="cell(c.time)" :y="row.y" height="17" :fill="c.color" stroke="#d1d5db" stroke-width="0.5"/>
                </g>
                <line v-if="shown" :x1="x(times[pointed])" :x2="x(times[pointed])" :y1="top" :y2="strip.length ? full : height - bottom" :stroke="PLANNER.axis"/>
            </svg>
            <div v-if="shown" class="planner-tip" :style="tip">
                <strong>{{ shown.time }}</strong>
                <span><i :style="{ background: PLANNER.clear }"></i>{{ name }} {{ shown.target < 0 ? 'is down' : Math.round(shown.target) + '° in the ' + shown.direction }}</span>
                <span v-if="shown.horizon !== undefined"><i :style="{ background: PLANNER.ground }"></i>Horizon {{ Math.round(shown.horizon) }}° there</span>
                <span><i :style="{ background: PLANNER.moon }"></i>Moon {{ shown.moon < 0 ? 'is down' : Math.round(shown.moon) + '°' }}</span>
                <template v-if="shown.hour">
                    <span v-if="shown.hour.dark && shown.hour.quality !== null">{{ ['A bad', 'A fair', 'A good'][shown.hour.quality] }} hour in the forecast</span>
                    <span>Cloud {{ shown.hour.cloud === null ? 'unknown' : shown.hour.cloud + '%' }}</span>
                    <span>Transparency {{ level(shown.hour.transparency) }}</span>
                    <span>Seeing {{ level(shown.hour.seeing) }}</span>
                </template>
            </div>
        </div>
    `,
};
