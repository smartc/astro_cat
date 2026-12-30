/**
 * What the planner shows of the sky at its location: the forecast for each hour, how it is scored, and the sun and the moon.
 */

const PlannerForecast = {
    components: { 'forecast-chart': ForecastChart, 'forecast-credit': ForecastCredit, 'sky-facts': SkyFacts },
    props: { sky: Object, forecast: Object, error: String, pickable: Boolean },
    emits: ['pick', 'scored'],

    data: () => ({ scoring: null, saving: false, problem: '' }),

    watch: { forecast: { immediate: true, handler(forecast) { if (forecast) this.scoring = { ...forecast.scoring }; } } },

    computed: {
        changed() { return JSON.stringify(this.scoring) !== JSON.stringify(this.forecast.scoring); },
    },

    methods: {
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
        <section class="min-w-0" aria-label="Sky tonight">
            <p v-if="error" class="text-red-700 mb-2" role="alert">{{ error }}</p>
            <p v-if="forecast?.problem" class="text-red-700 mb-2" role="alert">{{ forecast.problem }}. This is an earlier one.</p>
            <forecast-chart v-if="forecast" :forecast="forecast" :pickable="pickable" class="mb-3" @pick="$emit('pick', $event)"></forecast-chart>
            <sky-facts v-if="sky" :sky="sky"></sky-facts>
            <template v-if="forecast">
                <details class="mt-3">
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
                <forecast-credit :forecast="forecast" class="mt-2"></forecast-credit>
            </template>
        </section>
    `,
};
