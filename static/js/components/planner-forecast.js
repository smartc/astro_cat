/**
 * The Clear Sky Chart of a location: how good the next nights are for imaging.
 */

const FORECAST_LEVELS = ['too cloudy', 'poor', 'below average', 'average', 'above average', 'very good'];
// The colors of the chart, from the worst to the best
const FORECAST_CLOUD = ['#fafafa', '#e9e9e9', '#c1c1c1', '#adeded', '#99d9d9', '#76b6f6', '#62a2e2', '#4e8ece', '#2666a6', '#135393', '#003e7e'];
const FORECAST_FIVE = ['#f9f9f9', '#c7c7c7', '#95d5d5', '#63a3e3', '#2c6cac', '#003f7f'];
const FORECAST_GOOD = 2;
const FORECAST_SCORE = ['#dc2626', '#f59e0b', '#16a34a'];

// The hour of the chart that a time belongs to
const forecastAt = (forecast, time) => forecast?.hours[Math.round((time - Date.parse(forecast.hours[0].time)) / 36e5)];

const PlannerForecast = {
    props: { forecast: Object, site: Object, error: String, date: String, pickable: Boolean },
    emits: ['pick', 'scored'],

    data: () => ({ scoring: null, saving: false, problem: '' }),

    watch: { forecast: { immediate: true, handler(forecast) { if (forecast) this.scoring = { ...forecast.scoring }; } } },

    computed: {
        // As on SkyDisplay: now, tonight and tomorrow
        tiles() {
            const { now, nights } = this.forecast;
            return [this.now(now), ...nights.slice(0, 2).map(n => ({ name: this.name(n), date: n.date, word: n.word, first: this.sky(n), second: this.models(n) }))];
        },
        later() { return this.forecast.nights.slice(2); },
        changed() { return JSON.stringify(this.scoring) !== JSON.stringify(this.forecast.scoring); },
    },

    methods: {
        plannerDay, plannerTime,
        name({ date }) {
            const days = Math.round((Date.parse(date) - Date.parse(this.forecast.today)) / 864e5);
            return days < 0 ? 'Until dawn' : ['Tonight', 'Tomorrow'][days] || plannerDay(date, { weekday: 'long' });
        },
        now(now) {
            if (!now) return { name: 'Now', word: '–', first: 'Not in the chart', second: '' };
            const cloud = now.cloud === null ? '' : `${now.cloud}% cloud`;
            if (now.word === 'DAY') return { name: 'Now', word: 'DAY', first: now.next ? `Dark at ${plannerTime(now.next)}` : 'Daylight', second: cloud && `${cloud} now` };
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
        async save() {
            this.saving = true;
            this.problem = '';
            try {
                await ApiService.planner.saveScoring(this.scoring);
                this.$emit('scored');
            } catch (error) {
                this.problem = 'The scoring could not be saved';
            } finally {
                this.saving = false;
            }
        },
    },

    template: `
        <section class="planner-forecast" aria-label="Sky forecast">
            <p v-if="error" class="text-red-700" role="alert">{{ error }}</p>
            <template v-if="forecast">
                <p v-if="forecast.problem" class="text-red-700 mb-2" role="alert">{{ forecast.problem }}. This is an earlier one.</p>
                <div class="planner-outlook">
                    <div class="planner-nights">
                        <component :is="t.date && pickable ? 'button' : 'div'" v-for="t in tiles" :key="t.name" :type="t.date && pickable ? 'button' : null" :class="t.word.toLowerCase()"
                                   :aria-pressed="t.date && pickable ? t.date === date : null" @click="t.date && pickable && $emit('pick', t.date)">
                            <span>{{ t.name }}</span><strong>{{ t.word }}</strong><b>{{ t.first }}</b><small>{{ t.second }}</small>
                        </component>
                    </div>
                    <a v-if="forecast.picture" :href="forecast.page" target="_blank" rel="noopener" class="planner-thumb" title="Open the full chart">
                        <img :src="forecast.picture" :alt="'Clear Sky Chart for ' + site.name">
                    </a>
                </div>
                <p v-if="later.length" class="text-sm text-gray-700 mt-2"><template v-for="(n, i) in later" :key="n.date">{{ i ? ' · ' : '' }}{{ name(n) }}: <strong>{{ n.word }}</strong>, {{ sky(n).toLowerCase() }}{{ n.partial ? ' (part of the night)' : '' }}</template></p>
                <details class="mt-2">
                    <summary>Scoring</summary>
                    <form class="planner-site-form mt-2" @submit.prevent="save">
                        <label title="A good hour has no more cloud than this">Cloud at most<span><input v-model.number="scoring.cloud" type="number" min="0" max="100" step="5" required>%</span></label>
                        <label title="A good hour has at least this transparency">Transparency at least<select v-model.number="scoring.transparency">
                            <option :value="1">Poor</option><option :value="2">Below average</option><option :value="3">Average</option><option :value="4">Above average</option><option :value="5">Very good</option>
                        </select></label>
                        <label title="Good hours in a row that make a night GO">Hours for GO<span><input v-model.number="scoring.hours" type="number" min="1" max="16" required>h</span></label>
                        <label title="When only one model sees this many clear hours, the night is MAYBE. 0 turns this off">One model alone<span><input v-model.number="scoring.alone" type="number" min="0" max="12" required>h</span></label>
                        <label v-for="[key, label] in [['ecmwf', 'ECMWF'], ['rdps', 'RDPS'], ['hrrr', 'HRRR']]" :key="key" title="How much this model counts, from 0 to 10">{{ label }} weight<input v-model.number="scoring[key]" type="number" min="0" max="10" required></label>
                        <button v-if="changed" type="submit" class="dash-button" :disabled="saving">Save</button>
                        <p v-if="problem" class="w-full text-red-700" role="alert">{{ problem }}</p>
                    </form>
                </details>
                <p class="text-sm text-gray-600 mt-2">
                    <a :href="forecast.page" target="_blank" rel="noopener" class="underline">Clear Sky Chart</a> by <a href="https://darkdragonsastro.com" target="_blank" rel="noopener" class="underline">Dark Dragons Astronomy</a>, created by Attilla Danko.
                    Forecasts by Allan Rahill and the Canadian Meteorological Centre, ECMWF and NOAA. This chart is from {{ plannerDay(forecast.updated.slice(0, 10)) }}, {{ plannerTime(forecast.updated) }}.
                </p>
            </template>
        </section>
    `,
};
