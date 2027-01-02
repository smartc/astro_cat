/**
 * Targets Tab Component, and the target card it shares with the Overview.
 */

const TargetCard = {
    components: { 'dash-picture': DashPicture },
    props: ['target'],
    data: () => ({ NEW_DATA, NOT_USED, dashCount, usedText }),
    computed: {
        dot() {
            const { fill } = TARGET_STATES[this.target.state];
            return { background: fill, border: this.target.state === 'new' ? '2px solid #6b7280' : 0 };
        },
        ago() { return this.target.last ? dashAgo(this.target.last) : ''; },
        label() { return TARGET_STATES[this.target.state].label; },
    },
    template: `
        <button type="button" class="target-card" @click="$root.openSkyMap(target.key)">
            <span class="block relative">
                <dash-picture :src="$root.thumbnail.target(target.key)" alt=""></dash-picture>
                <span class="absolute top-2 left-2 right-2 flex flex-wrap gap-1">
                    <span v-if="target.new_sessions" class="dash-pill" :style="NEW_DATA.style" :title="dashCount(target.new_sessions, 'new session')">New data</span>
                    <span v-if="target.state === 'new'" class="dash-pill" :style="NOT_USED">Unused</span>
                </span>
                <span v-if="target.used_hours" class="used-bar" aria-hidden="true"><i :style="{ width: target.used_hours / target.hours * 100 + '%' }"></i></span>
            </span>
            <span class="block px-3 py-2">
                <span class="flex items-center font-semibold"><i class="target-dot mr-2" role="img" :aria-label="label" :title="label" :style="dot"></i>{{ target.name }}</span>
                <span class="flex flex-wrap justify-between gap-x-2 text-sm text-gray-600"><span>{{ target.used_hours ? usedText(target) : target.hours + ' h' }}</span><span>{{ ago }}</span></span>
            </span>
        </button>
    `,
};

const TargetsTab = {
    components: { 'target-card': TargetCard, 'dash-switch': DashSwitch },

    data: () => ({ filter: 'all', sort: 'recent', search: '' }),

    computed: {
        targets() { return this.$root.targets; },
        filters() { return targetFilters(this.targets); },
        shown() {
            const search = this.search.toLowerCase().replace(/\s/g, '');
            const list = this.targets.filter(t => inTargetFilter(t, this.filter)
                && t.name.toLowerCase().replace(/\s/g, '').includes(search));
            // They arrive with the latest first
            if (this.sort === 'hours') list.sort((a, b) => b.hours - a.hours);
            if (this.sort === 'name') list.sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
            return list;
        },
    },

    template: `
        <div>
            <div class="flex flex-wrap items-center gap-3 mb-4">
                <h2 class="text-xl font-bold text-gray-800 mr-auto">Targets</h2>
                <dash-switch v-model="filter" :options="filters" label="Show targets"></dash-switch>
                <dash-switch v-model="sort" :options="[['recent', 'Recent'], ['hours', 'Hours'], ['name', 'Name']]" label="Sort by"></dash-switch>
                <input v-model="search" type="search" aria-label="Search targets" placeholder="Search targets" class="border border-gray-300 rounded-lg px-3 py-2">
            </div>
            <div class="target-grid"><target-card v-for="target in shown" :key="target.key" :target="target"></target-card></div>
            <p v-if="!shown.length" class="text-center text-gray-500 py-8">{{ $root.imagingHistory ? 'No targets match.' : 'Loading…' }}</p>
        </div>
    `,
};
