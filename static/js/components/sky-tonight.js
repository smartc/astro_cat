/**
 * The sky in the next nights: the Clear Sky Chart of a location, with its verdicts, and the sun and the moon.
 * The planner shows parts of it, and the overview all of it in a card.
 */

const FORECAST_LEVELS = ['too cloudy', 'poor', 'below average', 'average', 'above average', 'very good'];
// The colors of the chart, from the worst to the best
const FORECAST_CLOUD = ['#fafafa', '#e9e9e9', '#c1c1c1', '#adeded', '#99d9d9', '#76b6f6', '#62a2e2', '#4e8ece', '#2666a6', '#135393', '#003e7e'];
const FORECAST_FIVE = ['#f9f9f9', '#c7c7c7', '#95d5d5', '#63a3e3', '#2c6cac', '#003f7f'];
const FORECAST_GOOD = 2;
const FORECAST_SCORE = ['#dc2626', '#f59e0b', '#16a34a'];

// The hour of the chart that a time belongs to
const forecastAt = (forecast, time) => forecast?.hours[Math.round((time - Date.parse(forecast.hours[0].time)) / 36e5)];

// Every hour of the chart, as on SkyDisplay
const ForecastChart = {
    mixins: [plannerWidth],
    props: { forecast: Object, pickable: Boolean },
    emits: ['pick'],

    data: () => ({ pointed: null, time: Date.now(), left: 58, right: 8, top: 16, row: 18 }),

    mounted() { this.clock = setInterval(() => { this.time = Date.now(); }, 60000); },
    beforeUnmount() { clearInterval(this.clock); },

    computed: {
        // From shortly before now, and as many as there is room for
        hours() {
            const all = this.forecast.hours, now = Math.round((this.time - Date.parse(all[0].time)) / 36e5);
            const first = now < all.length ? Math.max(0, now - 2) : 0;
            return all.slice(first, first + Math.max(12, Math.floor((this.width - this.left - this.right) / 7)));
        },
        size() { return Math.min(18, (this.width - this.left - this.right) / this.hours.length); },
        end() { return this.left + this.size * this.hours.length; },
        rows() {
            const cloud = (model) => (h) => FORECAST_CLOUD[h[model]];
            return [['Score', h => h.dark ? FORECAST_SCORE[h.quality] : '#1b2436'], ['RDPS', cloud('rdps')], ['ECMWF', cloud('ecmwf')], ['HRRR', cloud('hrrr')],
                    ['Transp.', h => FORECAST_FIVE[h.transparency]], ['Seeing', h => FORECAST_FIVE[h.seeing]], ['Dark', h => h.darkness]]
                .map(([name, color], i) => ({ name, y: this.top + i * this.row, colors: this.hours.map(h => color(h) || 'none') }));
        },
        bottom() { return this.top + this.rows.length * this.row; },
        height() { return this.bottom + 22; },
        ticks() {
            const every = this.size * 6 >= 32 ? 6 : 12;
            return this.hours.map((h, i) => ({ hour: Number(h.time.slice(11, 13)), date: h.time.slice(0, 10), x: this.left + (i + 0.5) * this.size }))
                .filter(({ hour, x }) => hour % every === 0 && x < this.end - 8)
                .map(t => ({ ...t, text: t.hour ? String(t.hour).padStart(2, '0') : plannerDay(t.date, { weekday: 'short' }) }));
        },
        now() {
            const x = this.left + ((this.time - Date.parse(this.hours[0].time)) / 36e5 + 0.5) * this.size;
            return x >= this.left && x <= this.end ? x : null;
        },
        shown() { return this.pointed === null ? null : this.hours[this.pointed]; },
        tip() { return { ...plannerTip(this.left + (this.pointed + 0.5) * this.size, this.width), top: `${this.top + this.row + 6}px` }; },
    },

    methods: {
        plannerDay, plannerTime,
        point(event) {
            const i = Math.floor((event.clientX - this.$el.getBoundingClientRect().left - this.left) / this.size);
            this.pointed = i >= 0 && i < this.hours.length ? i : null;
        },
        // The night that the hour belongs to
        pick() {
            if (!this.pickable || !this.shown) return;
            const { time } = this.shown, day = new Date(`${time.slice(0, 10)}T12:00:00Z`);
            if (Number(time.slice(11, 13)) < 12) day.setUTCDate(day.getUTCDate() - 1);
            this.$emit('pick', day.toISOString().slice(0, 10));
        },
        cloud(value) { return value === null ? 'no data' : `${100 - value * 10}% cloud`; },
        level(value) { return FORECAST_LEVELS[value] ?? 'unknown'; },
    },

    template: `
        <div class="planner-chart forecast-chart" :style="{ height: height + 'px' }" role="img"
             :aria-label="'Forecast for each hour. ' + forecast.nights.map(n => plannerDay(n.date, { weekday: 'long' }) + ' night: ' + n.word).join(', ')">
            <svg v-if="width" :width="width" :height="height" :style="pickable ? { cursor: 'pointer' } : null" @pointermove="point" @pointerleave="pointed = null" @click="pick">
                <g v-for="r in rows" :key="r.name">
                    <text :x="left - 7" :y="r.y + 12" text-anchor="end" :class="{ first: r.name === 'Score' }">{{ r.name }}</text>
                    <rect v-for="(color, i) in r.colors" :key="i" :x="(left + i * size).toFixed(2)" :y="r.y" :width="Math.max(1, size - 1).toFixed(2)" height="15" :fill="color"/>
                </g>
                <g v-for="t in ticks" :key="t.x">
                    <line v-if="!t.hour" :x1="t.x" :x2="t.x" :y1="top - 3" :y2="bottom" stroke="#ef4444" stroke-width="1.5"/>
                    <text :x="t.x" :y="height - 6" text-anchor="middle" :class="{ first: !t.hour }">{{ t.text }}</text>
                </g>
                <g v-if="now !== null">
                    <line :x1="now" :x2="now" :y1="top - 4" :y2="bottom" stroke="#fff"/>
                    <path :d="'M' + (now - 6) + ' 3h12l-6 8z'" fill="#fff"/>
                </g>
                <rect v-if="shown" :x="left + pointed * size - 1" :y="top - 2" :width="size + 1" :height="bottom - top + 1" fill="none" stroke="#fff"/>
            </svg>
            <div v-if="shown" class="planner-tip" :style="tip">
                <strong>{{ plannerDay(shown.time.slice(0, 10), { weekday: 'long' }) }} {{ plannerTime(shown.time) }}</strong>
                <span v-if="shown.dark && shown.quality !== null">{{ ['Bad', 'Fair', 'Good'][shown.quality] }} hour, {{ shown.cloud }}% cloud</span>
                <span>RDPS {{ cloud(shown.rdps) }}</span><span>ECMWF {{ cloud(shown.ecmwf) }}</span><span>HRRR {{ cloud(shown.hrrr) }}</span>
                <span>Transparency {{ level(shown.transparency) }}</span><span>Seeing {{ level(shown.seeing) }}</span>
            </div>
        </div>
    `,
};

// GO, MAYBE or NO for now, tonight and tomorrow
const ForecastTiles = {
    props: { forecast: Object, dark: Array },

    computed: {
        tiles() {
            const { now, nights } = this.forecast;
            return [this.now(now), ...nights.slice(0, 2).map(n => ({ name: this.name(n), word: n.word, first: this.sky(n), second: this.models(n) }))];
        },
        later() { return this.forecast.nights.slice(2); },
    },

    methods: {
        name({ date }) {
            const days = Math.round((Date.parse(date) - Date.parse(this.forecast.today)) / 864e5);
            return days < 0 ? 'Until dawn' : ['Tonight', 'Tomorrow'][days] || plannerDay(date, { weekday: 'long' });
        },
        now(now) {
            if (!now) return { name: 'Now', word: '–', first: 'Not in the chart', second: '' };
            const cloud = now.cloud === null ? '' : `${now.cloud}% cloud`;
            if (now.word === 'DAY') return { name: 'Now', word: 'DAY', first: now.next ? `Dark at ${plannerTime(this.dark?.[0] || now.next)}` : 'Daylight', second: cloud && `${cloud} now` };
            return { name: 'Now', word: now.word, first: cloud, second: now.transparency ? `Transparency ${FORECAST_LEVELS[now.transparency]}` : 'Too cloudy' };
        },
        sky({ clear, word, dark }) {
            if (clear) return `Clear ${plannerTime(clear[0])}–${plannerTime(clear[1])}`;
            return word === 'NO' ? `Cloudy ${plannerTime(dark[0])}–${plannerTime(dark[1])}` : 'Partly clear';
        },
        models({ model, agree, partial }) {
            if (model) return `Only ${model} sees it clear`;
            return `${agree ? 'Models agree' : 'Models disagree'}${partial ? ', part of the night' : ''}`;
        },
    },

    template: `
        <div>
            <div class="planner-nights">
                <div v-for="t in tiles" :key="t.name" :class="t.word.toLowerCase()"><span>{{ t.name }}</span><strong>{{ t.word }}</strong><b>{{ t.first }}</b><small>{{ t.second }}</small></div>
            </div>
            <p v-if="later.length" class="text-sm text-gray-700 mt-2"><template v-for="(n, i) in later" :key="n.date">{{ i ? ' · ' : '' }}{{ name(n) }}: <strong>{{ n.word }}</strong>, {{ sky(n).toLowerCase() }}{{ n.partial ? ' (part of the night)' : '' }}</template></p>
        </div>
    `,
};

const ForecastCredit = {
    props: { forecast: Object },
    methods: { plannerDay, plannerTime },
    template: `
        <p class="text-xs text-gray-600"><a :href="forecast.page" target="_blank" rel="noopener" class="underline">Clear Sky Chart</a> by <a href="https://darkdragonsastro.com" target="_blank" rel="noopener" class="underline">Dark Dragons Astronomy</a>,
            created by Attilla Danko. Forecasts by Allan Rahill and the Canadian Meteorological Centre, ECMWF and NOAA. This chart is from {{ plannerDay(forecast.updated.slice(0, 10)) }}, {{ plannerTime(forecast.updated) }}.</p>
    `,
};

// The sun and the moon of the night
const SkyFacts = {
    props: { sky: Object, phase: Boolean },

    computed: {
        facts() {
            const { sunset, sunrise, dark, moon } = this.sky, span = (times) => times ? times.map(plannerTime).join('–') : 'None';
            const moves = [['Rises', moon.rise], ['Sets', moon.set]].filter(([, time]) => time).sort((a, b) => Date.parse(a[1]) - Date.parse(b[1]));
            return [['Sunset', sunset ? plannerTime(sunset) : 'None'], ['Nautical dark', span(dark.nautical)], ['Astronomical dark', span(dark.astronomical)], ['Sunrise', sunrise ? plannerTime(sunrise) : 'None'],
                    ...moves.map(([name, time]) => [`Moon ${name.toLowerCase()}`, plannerTime(time)])];
        },
        // The lit part of the moon. It is drawn for a waxing moon in the north, and mirrored for the others
        lit() {
            const share = this.sky.moon.lit / 100;
            return `M0-10A10 10 0 0 1 0 10A${(10 * Math.abs(1 - 2 * share)).toFixed(2)} 10 0 0 ${share < 0.5 ? 0 : 1} 0-10Z`;
        },
        mirrored() { return this.sky.moon.waxing === this.sky.site.south; },
    },

    template: `
        <dl class="sky-facts">
            <div v-for="[name, value] in facts" :key="name"><dt>{{ name }}</dt><dd>{{ value }}</dd></div>
            <div v-if="phase" class="moon">
                <svg viewBox="-11 -11 22 22" width="30" height="30" aria-hidden="true"><circle r="10" fill="#1f2937"/><path :d="lit" :transform="mirrored ? 'scale(-1 1)' : null" fill="#f3f0e2"/><circle r="10" fill="none" stroke="#6b7280" stroke-width="0.7"/></svg>
                <span><dt>{{ sky.moon.name }}</dt><dd>{{ sky.moon.lit }}% lit</dd></span>
            </div>
        </dl>
    `,
};

const SkyTonight = {
    components: { 'forecast-chart': ForecastChart, 'forecast-tiles': ForecastTiles, 'forecast-credit': ForecastCredit, 'sky-facts': SkyFacts },

    data: () => ({ sky: null, forecast: null, error: '' }),

    computed: { active() { return this.$root.activeTab === 'dashboard'; } },

    // The page keeps the overview when another tab is open, and then nothing is asked for
    watch: { active: { immediate: true, handler(active) { if (active) this.load(); } } },

    mounted() {
        // The server only asks for a new chart after a while
        this.clock = setInterval(() => { if (this.active && !document.hidden) this.load(); }, 10 * 60000);
    },
    beforeUnmount() { clearInterval(this.clock); },

    methods: {
        async load() {
            try {
                const sky = (await ApiService.planner.getTonight()).data;
                this.sky = sky.site ? sky : null;
            } catch (error) {
                return;  // the rest of the overview doesn't need it
            }
            if (!this.sky?.site.forecast) return;
            try {
                this.forecast = (await ApiService.planner.getForecast(this.sky.site.id)).data;
                this.error = '';
            } catch (error) {
                this.forecast = null;
                this.error = error.response?.data?.detail?.toString() || error.message;
            }
        },
    },

    template: `
        <section v-if="sky" class="sky-card bg-white rounded-lg shadow-md p-6 min-w-0" aria-label="Sky tonight">
            <div class="flex flex-wrap items-center justify-between gap-2 mb-3">
                <h2 class="text-xl font-bold text-gray-800">Sky Tonight <span class="text-sm font-normal text-gray-600">{{ sky.site.name }}</span></h2>
                <button type="button" class="dash-button" @click="$root.changeTab('planner')">Open the planner</button>
            </div>
            <p v-if="error" class="text-red-700 mb-3" role="alert">{{ error }}</p>
            <p v-if="forecast?.problem" class="text-red-700 mb-3" role="alert">{{ forecast.problem }}. This is an earlier one.</p>
            <div class="sky-parts">
                <forecast-tiles v-if="forecast" :forecast="forecast" :dark="sky.dark.astronomical" class="tiles"></forecast-tiles>
                <forecast-chart v-if="forecast" :forecast="forecast" class="chart"></forecast-chart>
                <sky-facts :sky="sky" class="facts"></sky-facts>
                <forecast-credit v-if="forecast" :forecast="forecast" class="credit"></forecast-credit>
            </div>
        </section>
    `,
};
