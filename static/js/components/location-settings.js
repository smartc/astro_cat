/**
 * The locations of the planner and what blocks the view there, on the Configuration page.
 */

const LocationSettings = {
    components: { 'planner-sites': PlannerSites, 'planner-horizons': PlannerHorizons },

    data: () => ({ sites: null, siteId: null, horizonId: null, error: '' }),

    computed: {
        site() { return this.sites.find(s => s.id === this.siteId) || this.sites[0] || null; },
        horizon() { return this.site.horizons.find(h => h.id === this.horizonId) || this.site.horizons[0] || null; },
    },

    watch: {
        '$root.activeTab': { immediate: true, handler(tab) { if (tab === 'configuration' && !this.sites) this.load(); } },
    },

    methods: {
        async load() {
            this.error = '';
            try {
                this.sites = (await ApiService.planner.get()).data.sites;
            } catch (e) {
                this.error = 'The locations could not be loaded.';
            }
        },

        // The answer has the location and the horizon that were just saved, if there are any
        useSites({ sites, chosen, horizon }) {
            const known = this.sites.some(s => s.horizons.some(h => h.id === horizon));
            this.sites = sites;
            if (chosen) this.siteId = chosen;
            if (!horizon) return;
            this.horizonId = horizon;
            // The planner starts with a new one
            if (!known) localStorage.setItem(PLANNER_HORIZONS, JSON.stringify({ ...JSON.parse(localStorage.getItem(PLANNER_HORIZONS) || '{}'), [chosen]: horizon }));
        },
    },

    template: `
        <section class="planner bg-white rounded-lg shadow p-6" aria-label="Locations">
            <h2 class="text-xl font-bold mb-1">Locations and Horizons</h2>
            <p class="text-sm text-gray-600 mb-4">Where you image from, for the Planner and Sky Tonight. Each location can have several horizons, for example one for each pier.</p>
            <p v-if="error" class="text-red-700" role="alert">{{ error }}</p>
            <div v-if="sites" class="flex flex-wrap items-end gap-4">
                <planner-sites :sites="sites" :site="site" editable @choose="siteId = $event.id" @saved="useSites"></planner-sites>
                <planner-horizons v-if="site" :site="site" :horizon="horizon" editable @choose="horizonId = $event" @saved="useSites"></planner-horizons>
            </div>
        </section>
    `,
};
