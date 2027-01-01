/**
 * Projects of Target Scheduler, on all computers: what was taken, what is left, and if the season is long enough.
 */

const PROJECT_MONTHS = 6;  // on the chart of the seasons
const PROJECT_DAY = 86400000;

// At noon, so that a change of the clock doesn't matter
const projectDay = (text) => new Date(`${text.slice(0, 10)}T12:00:00`);
const projectDate = (text) => projectDay(text).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
const projectHours = (hours) => `${hours >= 100 ? Math.round(hours) : Number(hours.toFixed(1))} h`;

/** Chooses targets of a wish list, and makes the file that Target Scheduler imports. */
const ImportWishList = {
    emits: ['close'],
    data: () => ({ lists: null, wishes: [], listId: null, left: [], error: '', done: false }),

    computed: {
        listed() { return this.wishes.filter(w => w.list_id === this.listId); },
        chosen() { return this.listed.filter(w => !this.left.includes(w.id)); },
        list() { return this.lists.find(l => l.id === this.listId); },
    },

    watch: { chosen() { this.done = false; } },

    async mounted() {
        this.$refs.close.focus();
        try {
            const { lists, wishes } = (await ApiService.planner.getWishes()).data;
            this.wishes = wishes;
            this.listId = lists[0]?.id ?? null;
            this.lists = lists;
        } catch (e) {
            this.error = 'The wish lists could not be loaded.';
        }
    },

    methods: {
        tick(wish) { this.left = this.left.includes(wish.id) ? this.left.filter(id => id !== wish.id) : [...this.left, wish.id]; },
        about(wish) {
            const panels = wish.columns * wish.rows;
            return [wish.target.common, `${wish.camera} · ${wish.telescope}`, panels > 1 ? `${panels} panels` : ''].filter(Boolean).join(' · ');
        },
        download() {
            TargetScheduler.download(this.chosen, `AstroCat ${this.list.name} ${new Date().toLocaleDateString('sv')}`);
            this.done = true;
        },
    },

    template: `
        <div data-dialog class="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center p-4" style="z-index: 300;">
            <form class="bg-white rounded-lg w-full max-w-lg flex flex-col text-sm" style="max-height: 92vh;" role="dialog" aria-modal="true" aria-labelledby="import-title" @submit.prevent="download">
                <h3 id="import-title" class="text-lg font-bold px-5 py-4 border-b">Import wish list</h3>
                <div class="flex-1 overflow-y-auto px-5 py-4">
                    <p v-if="error" role="alert" class="text-red-700">{{ error }}</p>
                    <p v-else-if="!lists" class="text-gray-600">Loading the wish lists…</p>
                    <template v-else>
                        <label class="block mb-3">Wish list
                            <select v-model="listId" class="block w-full border border-gray-300 rounded px-3 py-2 mt-1"><option v-for="l in lists" :key="l.id" :value="l.id">{{ l.name }}</option></select>
                        </label>
                        <p v-if="!listed.length" class="text-gray-600">This list is empty. Add targets to it in the Planner.</p>
                        <label v-for="w in listed" :key="w.id" class="add-choice">
                            <input type="checkbox" :checked="!left.includes(w.id)" @change="tick(w)">
                            <span class="flex-1"><strong>{{ w.name }}</strong> <span class="text-gray-600">{{ about(w) }}</span></span>
                        </label>
                        <p class="mt-4 text-gray-600">Target Scheduler only takes new targets from a file. Download it, and then choose it for the bulk import of targets in the project that you want. The exposure plans are added there.</p>
                    </template>
                </div>
                <div class="flex flex-wrap items-center justify-end gap-2 px-5 py-3 border-t bg-gray-50 rounded-b-lg">
                    <span class="mr-auto text-gray-600" aria-live="polite">{{ done ? 'Downloaded.' : '' }}</span>
                    <button ref="close" type="button" data-dialog-close class="dash-button" @click="$emit('close')">Close</button>
                    <button type="submit" class="dash-button primary" :disabled="!chosen.length">Download file</button>
                </div>
            </form>
        </div>
    `,
};

const ProjectsTab = {
    components: { 'dash-switch': DashSwitch, 'import-wish-list': ImportWishList },

    data: () => ({ computers: null, today: '', reading: false, error: '', profile: '', which: 'active', open: [], importing: false, projectHours }),

    computed: {
        // The forecast still counts the other profiles of the computer, as they share its nights
        shown() {
            if (!this.profile) return this.computers;
            return this.computers.filter(c => c.id === this.chosen?.computer).map(c => {
                const projects = c.projects.filter(p => p.profile === this.chosen.name);
                return { ...c, projects, profile: this.chosen, left: projects.reduce((sum, p) => sum + (p.state === 'active' ? p.left : 0), 0) };
            });
        },
        profiles() { return this.computers.flatMap(c => c.profiles.map(p => ({ key: `${c.id} ${p.name}`, computer: c.id, where: c.name, name: p.name, in_use: p.in_use }))); },
        chosen() { return this.profiles.find(p => p.key === this.profile); },

        // The months of the chart, each with the part of the width that it has
        months() {
            const first = projectDay(this.today), end = this.end, months = [];
            for (let at = first; at < end;) {
                const next = new Date(at.getFullYear(), at.getMonth() + 1, 1, 12);
                months.push({ name: at.toLocaleDateString(undefined, { month: 'short' }), days: Math.round((Math.min(next, end) - at) / PROJECT_DAY) });
                at = next;
            }
            return months;
        },
        end() { const first = projectDay(this.today); return new Date(first.getFullYear(), first.getMonth() + PROJECT_MONTHS, 1, 12); },

        summary() {
            const active = this.shown.flatMap(c => c.projects).filter(p => p.state === 'active');
            const count = (test, one, many) => { const n = active.filter(test).length; return n ? `${n} ${n === 1 ? one : many}` : ''; };
            return [
                `${active.length} active ${active.length === 1 ? 'project' : 'projects'}`,
                count(p => p.verdict === 'this_season', 'should finish this season', 'should finish this season'),
                count(p => p.verdict === 'next_season', 'needs another season', 'need another season'),
                count(p => p.verdict === 'done', 'has reached its goal', 'have reached their goals'),
            ].filter(Boolean).join(', ') + '.';
        },
    },

    watch: { '$root.activeTab': { immediate: true, handler(tab) { if (tab === 'projects') this.load(); } } },

    methods: {
        // What is known at once, and then what the computers say now
        async load() {
            this.error = '';
            try {
                this.show((await ApiService.projects.get()).data);
            } catch (e) {
                this.error = 'The projects could not be loaded.';
                return;
            }
            const old = (c) => !c.read_at || Date.now() - new Date(c.read_at) > 10 * 60000;
            if (this.computers.some(old)) this.refresh();
        },
        async refresh() {
            if (this.reading) return;
            this.reading = true;
            this.error = '';
            try {
                this.show((await ApiService.projects.refresh()).data);
            } catch (e) {
                this.error = 'The computers could not be read.';
            } finally {
                this.reading = false;
            }
        },
        show({ computers, today }) {
            this.today = today;
            this.computers = computers;
            if (!this.chosen) this.profile = '';
        },

        // The ones to work on first, in the order that the forecast takes them
        projects(computer) {
            const order = { this_season: 0, next_season: 0, unknown: 0, waiting: 1, never: 2, empty: 3, done: 4 };
            return computer.projects.filter(p => this.which === 'all' || p.state === 'active').sort((a, b) =>
                (a.state !== 'active') - (b.state !== 'active') || (order[a.verdict] ?? 0) - (order[b.verdict] ?? 0) || b.priority - a.priority
                || (a.season?.days ?? 999) - (b.season?.days ?? 999) || a.name.localeCompare(b.name));
        },
        gear(computer, project) {
            const profile = computer.profiles.find(p => p.name === project.profile);
            return profile?.camera ? `${profile.camera} · ${profile.telescope}` : project.profile;
        },
        toggle(project) { this.open = this.open.includes(project.id) ? this.open.filter(id => id !== project.id) : [...this.open, project.id]; },
        percent(part, whole) { return `${whole ? Math.min(100, part / whole * 100) : 0}%`; },

        read(computer) {
            if (!computer.read_at) return computer.error || 'Not read yet';
            const minutes = Math.round((Date.now() - new Date(computer.read_at)) / 60000);
            const ago = minutes < 1 ? 'just now' : minutes < 60 ? `${minutes} min ago` : new Date(computer.read_at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
            return `Last read ${ago}`;
        },
        // By the clock of N.I.N.A.'s computer. Only a plan that isn't over yet
        tonight(computer) {
            if (computer.profile && !computer.profile.in_use) return 'This profile isn\'t in use';
            if (!computer.tonight) return 'Not known';
            const plan = computer.tonight.filter(part => part.end.slice(0, 10) >= this.today);
            return plan.map(part => `${part.name} ${part.start.slice(11, 16)}–${part.end.slice(11, 16)}`).join(', ') || 'Nothing planned';
        },
        pace(computer) {
            if (!computer.pace) return 'Not enough frames yet to know the pace';
            return `About ${computer.pace.week} h a week and ${computer.pace.night} h a night${computer.profile && computer.profiles.length > 1 ? ', with all profiles' : ''}. ${projectHours(computer.left)} left.`;
        },
        horizonCaution({ name, horizon }) {
            if (horizon.apart) {
                const { side, azimuth, theirs, ours } = horizon.apart;
                return `N.I.N.A.'s horizon on ${name} isn't like ${horizon.name} here. The biggest difference is in the ${side}, at azimuth ${azimuth}°: ${theirs}° in N.I.N.A. and ${ours}° here. This page uses N.I.N.A.'s.`;
            }
            if (!horizon.read) return `N.I.N.A.'s horizon on ${name} isn't known, so the planner's lowest altitude is used for the seasons.`;
            return '';
        },

        x(day) { const first = projectDay(this.today); return Math.max(0, Math.min(100, (projectDay(day) - first) / (this.end - first) * 100)); },
        // The season under way, or the next one if it's on the chart
        seasonBar({ season }) {
            if (!season) return null;
            if (season.all_year) return { left: '0%', width: '100%' };
            const from = season.now ? 0 : this.x(season.first), to = !season.now && season.last < season.first ? 100 : this.x(season.last);
            return to > from ? { left: `${from}%`, width: `${to - from}%` } : null;
        },
        needBar(project) {
            if (project.verdict === 'this_season') return { width: `${Math.max(1, this.x(project.finish))}%`, background: '#1e40af' };
            if (project.verdict === 'next_season') return { width: project.season.all_year ? '100%' : `${Math.max(1, this.x(project.season.last))}%`, background: '#b45309' };
            return null;
        },
        verdict(p) {
            if (p.state !== 'active') return { text: { draft: 'Draft', inactive: 'Inactive', closed: 'Closed' }[p.state] || p.state, color: '#4b5563', why: p.verdict === 'done' ? 'Goal reached' : `${projectHours(p.left)} left` };
            const ends = p.season && !p.season.all_year && p.season.now ? `season ends ${projectDate(p.season.last)}` : '';
            switch (p.verdict) {
                case 'done': return { text: 'Goal reached', color: '#166534', why: 'Still active in Target Scheduler' };
                case 'empty': return { text: 'No exposure plans', color: '#4b5563', why: '' };
                case 'never': return { text: 'Never high enough', color: '#b91c1c', why: 'With its horizon and offset' };
                case 'waiting': return { text: 'Out of season', color: '#4b5563', why: `Starts ${projectDate(p.season.first)}` };
                case 'this_season': return { text: 'Finishes this season', color: '#1e40af', why: [`About ${projectDate(p.finish)}`, ends].filter(Boolean).join(', ') };
                case 'next_season': return { text: 'Needs another season', color: '#92400e', why: [`${projectHours(p.short)} short`, ends].join(', ') };
                default: return { text: ends ? ends[0].toUpperCase() + ends.slice(1) : 'In season', color: '#374151', why: '' };
            }
        },
        nights(p) { return p.nights ? `needs ${p.nights} ${p.nights === 1 ? 'night' : 'nights'}` : ''; },
        plan(e) { return `${e.taken} of ${e.desired}` + (e.left ? `, ${e.left} left` : ''); },
        openPlanner(target) { this.$root.openPlanner({ key: null, name: target.name, ra: target.ra, dec: target.dec }); },
    },

    template: `
        <div class="projects">
            <div class="flex flex-wrap items-center gap-3 mb-5">
                <div style="flex: 1 1 300px"><h2 class="text-2xl font-bold text-gray-800">Projects</h2><p v-if="computers?.length" class="text-sm text-gray-600">{{ summary }}</p></div>
                <template v-if="computers?.length">
                    <select v-if="profiles.length > 1" v-model="profile" class="dash-button projects-profile" aria-label="Profile">
                        <option value="">All profiles</option>
                        <option v-for="p in profiles" :key="p.key" :value="p.key">{{ p.where }}: {{ p.name }}</option>
                    </select>
                    <dash-switch v-model="which" :options="[['active', 'Active'], ['all', 'All states']]" label="Projects to show"></dash-switch>
                    <button type="button" class="dash-button" :disabled="reading" @click="refresh">{{ reading ? 'Reading…' : 'Refresh' }}</button>
                </template>
                <button type="button" class="dash-button primary" @click="importing = true">Import wish list</button>
            </div>
            <p v-if="error" role="alert" class="mb-4 text-red-700">{{ error }}</p>
            <p v-if="!computers && !error" class="text-gray-600">Loading…</p>
            <section v-if="computers && !computers.length" class="bg-white rounded-lg shadow-md p-5">
                <h3 class="text-lg font-bold text-gray-800">No computers yet</h3>
                <p class="mt-1 text-gray-600">Add the computers that run N.I.N.A. with Target Scheduler on the <a href="/?tab=configuration" class="underline" @click.exact.prevent="$root.changeTab('configuration')">Configuration page</a>, and turn on Target Scheduler's API in the preferences of the profile that you use.</p>
            </section>

            <template v-if="computers">
            <section v-for="c in shown" :key="c.id" class="bg-white rounded-lg shadow-md p-5 mb-5" :aria-label="c.name">
                <div class="flex flex-wrap gap-x-8 gap-y-3 mb-3 text-sm">
                    <div style="flex: 1 1 200px"><h3 class="text-lg font-bold text-gray-800">{{ c.name }}</h3><p class="text-gray-600">{{ read(c) }}</p></div>
                    <div style="flex: 2 1 300px"><strong>Tonight</strong><p class="text-gray-600">{{ tonight(c) }}</p></div>
                    <div style="flex: 1 1 240px"><strong>Average pace</strong><p class="text-gray-600">{{ pace(c) }}</p></div>
                </div>
                <p v-if="c.error && c.read_at" class="project-caution">{{ c.error }} This is what it had when it was last read.</p>
                <p v-if="c.projects.length && horizonCaution(c)" class="project-caution">{{ horizonCaution(c) }}</p>

                <p v-if="!projects(c).length && c.read_at" class="text-sm text-gray-600">No active projects.</p>
                <template v-if="projects(c).length">
                <div class="project-row project-head" aria-hidden="true">
                    <span class="name">Project</span><span class="taken">Taken</span>
                    <span class="season months"><span v-for="m in months" :key="m.name" :style="{ flex: m.days + ' 1 0' }">{{ m.name }}</span></span>
                    <span class="verdict">This season</span>
                </div>
                <div v-for="p in projects(c)" :key="p.id" class="project">
                    <div class="project-row">
                        <button type="button" class="name" :aria-expanded="open.includes(p.id)" @click="toggle(p)">
                            <span class="arrow" aria-hidden="true">{{ open.includes(p.id) ? '▾' : '▸' }}</span>
                            <span><strong>{{ p.name }}</strong><span v-if="p.cautions.length" class="project-mark">Check horizon</span><small>{{ gear(c, p) }}<template v-if="p.mosaic && p.targets.length > 1"> · {{ p.targets.length }} panels</template></small></span>
                        </button>
                        <div class="taken"><div class="project-bar"><i :style="{ width: percent(p.taken, p.goal) }"></i></div><small>{{ projectHours(p.taken) }} of {{ projectHours(p.goal) }}<template v-if="nights(p)">, {{ nights(p) }}</template></small></div>
                        <div class="season" aria-hidden="true"><i v-if="seasonBar(p)" class="open" :style="seasonBar(p)"></i><i v-if="p.state === 'active' && needBar(p)" class="need" :style="needBar(p)"></i></div>
                        <div class="verdict"><strong :style="{ color: verdict(p).color }">{{ verdict(p).text }}</strong><span v-if="p.closing" class="project-mark">Closing soon</span><small>{{ verdict(p).why }}</small></div>
                    </div>
                    <div v-if="open.includes(p.id)" class="project-detail">
                        <p v-for="caution in p.cautions" :key="caution" class="project-caution">{{ caution }}</p>
                        <div v-for="t in p.targets" :key="t.name" class="project-target">
                            <p class="flex flex-wrap gap-x-4"><strong class="mr-auto">{{ t.name }}<span v-if="!t.active" class="font-normal text-gray-600"> (turned off)</span></strong><button type="button" class="link" :aria-label="'Open ' + t.name + ' in Planner'" @click="openPlanner(t)">Open in Planner</button></p>
                            <div v-for="(e, i) in t.plans" :key="i" class="project-plan">
                                <span class="template">{{ e.template }}</span><span class="exposure">{{ e.filter }}, {{ e.exposure }} s</span>
                                <span class="project-bar"><i :style="{ width: percent(e.taken, e.desired) }"></i></span><span class="count">{{ plan(e) }}</span>
                            </div>
                            <p v-if="!t.plans.length" class="text-gray-600">No exposure plans.</p>
                        </div>
                    </div>
                </div>
                </template>
            </section>
            <p v-if="shown.some(c => c.read_at)" class="text-sm text-gray-600 max-w-4xl">Light blue is the season that's left, with the horizon and offset of each project. The darker bar is when a project should be finished at the average pace of the last 120 days. All profiles of a computer share its nights: a higher priority goes first, and then the project whose season ends first. Nights are counted as if it was the only project. Taken frames count before Target Scheduler has graded them.</p>
            </template>

            <import-wish-list v-if="importing" @close="importing = false"></import-wish-list>
        </div>
    `,
};
