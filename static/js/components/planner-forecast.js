/**
 * What the planner shows of the sky at its location: the forecast for each hour, and the sun and the moon.
 */

const PlannerForecast = {
    components: { 'forecast-chart': ForecastChart, 'forecast-credit': ForecastCredit, 'sky-facts': SkyFacts },
    props: { sky: Object, forecast: Object, error: String, pickable: Boolean },
    emits: ['pick'],

    template: `
        <section class="min-w-0" aria-label="Sky tonight">
            <p v-if="error" class="text-red-700 mb-2" role="alert">{{ error }}</p>
            <p v-if="forecast?.problem" class="text-red-700 mb-2" role="alert">{{ forecast.problem }}. This is an earlier one.</p>
            <forecast-chart v-if="forecast" :forecast="forecast" :pickable="pickable" class="mb-3" @pick="$emit('pick', $event)"></forecast-chart>
            <sky-facts v-if="sky" :sky="sky" phase></sky-facts>
            <forecast-credit v-if="forecast" :forecast="forecast" class="mt-2"></forecast-credit>
        </section>
    `,
};
