/**
 * How the hours and nights of the Clear Sky Charts are scored, on the Configuration page.
 */

const ForecastSettings = {
    data: () => ({ scoring: null, saving: false, message: '', error: '' }),

    template: `
        <form class="bg-white rounded-lg shadow p-6" @submit.prevent="save">
            <h2 class="text-xl font-bold mb-1">Forecast Scoring</h2>
            <p class="text-sm text-gray-600 mb-4">How the Clear Sky Charts on the Overview and in the Planner are scored. You can turn a forecast on for each location, when you edit it above.</p>
            <div v-if="scoring" class="grid md:grid-cols-2 lg:grid-cols-4 gap-4">
                <label class="block text-sm font-medium text-gray-700">Cloud in a good hour, at most (%)
                    <input v-model.number="scoring.cloud" type="number" min="0" max="100" step="5" required class="w-full mt-1 px-3 py-2 border border-gray-300 rounded font-normal">
                </label>
                <label class="block text-sm font-medium text-gray-700">Transparency, at least
                    <select v-model.number="scoring.transparency" class="w-full mt-1 px-3 py-2 border border-gray-300 rounded font-normal">
                        <option :value="1">Poor</option><option :value="2">Below average</option><option :value="3">Average</option><option :value="4">Above average</option><option :value="5">Very good</option>
                    </select>
                </label>
                <label class="block text-sm font-medium text-gray-700">Good hours in a row for GO
                    <input v-model.number="scoring.hours" type="number" min="1" max="16" required class="w-full mt-1 px-3 py-2 border border-gray-300 rounded font-normal">
                </label>
                <label class="block text-sm font-medium text-gray-700">Clear hours in one model alone for MAYBE
                    <input v-model.number="scoring.alone" type="number" min="0" max="12" required class="w-full mt-1 px-3 py-2 border border-gray-300 rounded font-normal">
                    <span class="block mt-1 text-xs font-normal text-gray-600">0 turns this off</span>
                </label>
                <label v-for="[key, label] in [['ecmwf', 'ECMWF'], ['rdps', 'RDPS'], ['hrrr', 'HRRR']]" :key="key" class="block text-sm font-medium text-gray-700">{{ label }} weight (0 to 10)
                    <input v-model.number="scoring[key]" type="number" min="0" max="10" required class="w-full mt-1 px-3 py-2 border border-gray-300 rounded font-normal">
                </label>
            </div>
            <div class="flex flex-wrap items-center gap-3 mt-4">
                <button type="submit" class="dash-button primary" :disabled="saving || !scoring">{{ saving ? 'Saving…' : 'Save' }}</button>
                <span class="text-sm" aria-live="polite"><span v-if="error" class="text-red-800">{{ error }}</span><span v-else class="text-gray-600">{{ message }}</span></span>
            </div>
        </form>
    `,

    watch: {
        scoring: { deep: true, handler() { this.message = ''; } },
        '$root.activeTab': { immediate: true, handler(tab) { if (tab === 'configuration' && !this.scoring) this.load(); } },
    },

    methods: {
        async load() {
            this.error = '';
            try {
                this.scoring = (await ApiService.planner.getScoring()).data;
            } catch (e) {
                this.error = 'The scoring could not be loaded.';
            }
        },
        async save() {
            Object.assign(this, { saving: true, message: '', error: '' });
            try {
                await ApiService.planner.saveScoring(this.scoring);
                this.message = 'Saved.';
            } catch (e) {
                this.error = 'The scoring could not be saved.';
            } finally {
                this.saving = false;
            }
        },
    },
};
