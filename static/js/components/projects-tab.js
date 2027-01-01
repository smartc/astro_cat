/**
 * Projects of Target Scheduler, on all computers: what was taken, what is left, and if the season is long enough.
 */

const PROJECT_FILTERS = 'fitscat_project_filters';  // what was chosen on the page, kept in the browser
const PROJECT_MONTHS = 6;  // on the chart of the seasons
const PROJECT_DAY = 86400000;

// At noon, so that a change of the clock doesn't matter
const projectDay = (text) => new Date(`${text.slice(0, 10)}T12:00:00`);
const projectDate = (text) => projectDay(text).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
const projectHours = (hours) => `${hours >= 100 ? Math.round(hours) : Number(hours.toFixed(1))} h`;

const PROJECT_NINA = '#2563eb';

// Just past this azimuth, as two points can share one
const horizonAt = (points, azimuth) => {
    const i = points.findIndex(([a], n) => n && azimuth < a && azimuth >= points[n - 1][0]);
    if (i < 0) return points[points.length - 1][1];
    const [[a, low], [b, high]] = [points[i - 1], points[i]];
    return low + (high - low) * (azimuth - a) / (b - a);
};

/** N.I.N.A.'s horizon on a computer over the one here, and a form to keep it as a new one. */
const HorizonOverlay = {
    mixins: [plannerWidth],
    props: { computer: Object },
    emits: ['imported'],
    data() {
        return { PLANNER, PROJECT_NINA, height: 250, left: 34, right: 12, top: 10, bottom: 22, pointed: null, name: `${this.computer.name} N.I.N.A.`.slice(0, 50), use: true, busy: false, error: '' };
    },

    computed: {
        apart() { return this.computer.horizon.apart; },
        theirs() { return wholeHorizon(this.apart.their_points); },
        ours() { return wholeHorizon(this.apart.our_points); },
        most() { return Math.min(90, Math.ceil((Math.max(...[...this.theirs, ...this.ours].map(p => p[1])) + 5) / 15) * 15); },
        ticks() { return Array.from({ length: this.most / 15 + 1 }, (_, i) => i * 15); },
        shown() { return this.pointed === null ? null : { theirs: Math.round(horizonAt(this.theirs, this.pointed)), ours: Math.round(horizonAt(this.ours, this.pointed)) }; },
        tip() { return plannerTip(this.x(this.pointed), this.width); },
    },

    methods: {
        plannerDirection,
        x(azimuth) { return +(this.left + azimuth / 360 * (this.width - this.left - this.right)).toFixed(1); },
        y(altitude) { return +(this.top + (1 - Math.min(this.most, Math.max(0, altitude)) / this.most) * (this.height - this.top - this.bottom)).toFixed(1); },
        line(points) { return points.map(([a, h]) => `${this.x(a)} ${this.y(h)}`).join('L'); },
        ground(points) { return `M${this.x(0)} ${this.y(0)}L${this.line(points)}L${this.x(360)} ${this.y(0)}Z`; },
        point(event) {
            const share = (event.clientX - this.$refs.chart.getBoundingClientRect().left - this.left) / (this.width - this.left - this.right);
            this.pointed = Math.min(359, Math.max(0, Math.round(share * 360)));
        },
        exportOurs() { downloadHorizon(this.computer.horizon.name, this.apart.our_points); },
        async keep() {
            this.busy = true;
            this.error = '';
            try {
                this.$emit('imported', (await ApiService.projects.importHorizon(this.computer.id, { name: this.name, use: this.use })).data);
            } catch (e) {
                const detail = e.response?.data?.detail;
                this.error = typeof detail === 'string' ? detail : 'The horizon could not be imported.';
            } finally {
                this.busy = false;
            }
        },
    },

    template: `
        <div class="project-detail horizon-overlay">
            <div ref="chart" class="planner-chart" :style="{ height: height + 'px' }" role="img" :aria-label="'The horizon of N.I.N.A. on ' + computer.name + ' over ' + computer.horizon.name + ', from north through east, south and west. They differ most at ' + apart.azimuth + '°, with ' + apart.theirs + '° and ' + apart.ours + '°.'">
                <svg v-if="width" :width="width" :height="height" @pointermove="point" @pointerleave="pointed = null">
                    <rect :width="width" :height="height" fill="transparent"/>
                    <path :d="ground(ours)" :fill="PLANNER.ground"/>
                    <path :d="ground(theirs)" :fill="PROJECT_NINA" fill-opacity="0.12"/>
                    <g v-for="tick in ticks" :key="tick">
                        <line :x1="left" :x2="width - right" :y1="y(tick)" :y2="y(tick)" :stroke="tick ? PLANNER.grid : PLANNER.dark"/>
                        <text :x="left - 6" :y="y(tick) + 4" text-anchor="end">{{ tick }}°</text>
                    </g>
                    <path :d="'M' + line(ours)" fill="none" :stroke="PLANNER.limit" stroke-width="2" stroke-linejoin="round"/>
                    <path :d="'M' + line(theirs)" fill="none" :stroke="PROJECT_NINA" stroke-width="2" stroke-linejoin="round"/>
                    <text v-for="(name, i) in ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW', 'N']" :key="name + i" :x="x(i * 45)" :y="height - 5" text-anchor="middle">{{ name }}</text>
                    <line v-if="shown" :x1="x(pointed)" :x2="x(pointed)" :y1="top" :y2="height - bottom" :stroke="PLANNER.axis"/>
                </svg>
                <div v-if="shown" class="planner-tip" :style="tip">
                    <strong>{{ pointed }}°, {{ plannerDirection(pointed) }}</strong>
                    <span><i class="line" :style="{ background: PROJECT_NINA }"></i>N.I.N.A. {{ shown.theirs }}°</span>
                    <span><i class="line" :style="{ background: PLANNER.limit }"></i>AstroCat {{ shown.ours }}°</span>
                </div>
            </div>
            <div class="planner-legend">
                <span><i class="line" :style="{ background: PROJECT_NINA }"></i>N.I.N.A. on {{ computer.name }}</span>
                <span><i class="line" :style="{ background: PLANNER.limit }"></i>{{ computer.horizon.name }} in AstroCat</span>
                <span>Without the offsets of the projects</span>
            </div>
            <p v-if="apart.walls" class="mt-3">The points are the same, so there is nothing new to import. To get the walls in N.I.N.A. as well, <button type="button" class="link" @click="exportOurs">export {{ computer.horizon.name }}</button> and load the file there, in each profile.</p>
            <form class="flex flex-wrap items-center gap-x-4 gap-y-2 mt-3" @submit.prevent="keep">
                <label>Import N.I.N.A.'s as <input v-model="name" type="text" maxlength="50" required autocomplete="off" class="px-3 py-2 border border-gray-300 rounded"></label>
                <label class="flex items-center gap-2"><input v-model="use" type="checkbox">Compare {{ computer.name }} with it from now on</label>
                <button type="submit" class="dash-button small" :disabled="busy">{{ busy ? 'Importing…' : 'Import' }}</button>
                <span class="text-gray-600">{{ computer.horizon.name }} stays as it is.</span>
            </form>
            <p v-if="error" role="alert" class="mt-2 text-red-700">{{ error }}</p>
        </div>
    `,
};

const ProjectsTab = {
    components: { 'dash-switch': DashSwitch, 'planner-wishes': PlannerWishes, 'horizon-overlay': HorizonOverlay },

    data() {
        const { view = 'computers', computer = '', profiles = {}, which = 'active' } = JSON.parse(localStorage.getItem(PROJECT_FILTERS) || '{}');
        return { computers: null, on: true, watch: 0, now: Date.now(), today: '', saving: false, reading: false, error: '', view, computer, profiles, which, overlays: [], open: [], targets: {}, projectHours };
    },

    computed: {
        // The forecast still counts the other profiles of the computer, as they share its nights
        shown() {
            return this.computers.filter(c => !this.computer || c.name === this.computer).map(c => {
                const profile = c.profiles.find(p => p.name === this.profiles[c.id]);
                if (!profile) return c;
                const projects = c.projects.filter(p => p.profile === profile.name);
                return { ...c, projects, profile, left: projects.reduce((sum, p) => sum + (p.state === 'active' ? p.left : 0), 0) };
            });
        },
        list: () => WishLists.list,
        filters() { return JSON.stringify({ view: this.view, computer: this.computer, profiles: this.profiles, which: this.which }); },
        views() { return [['computers', 'Computers'], ['wishes', 'Wish lists']]; },
        choices() { return [['', 'All'], ...this.computers.map(c => [c.name, c.name])]; },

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

    watch: {
        '$root.activeTab': { immediate: true, handler(tab) { if (tab === 'projects') this.load(); } },
        // Times such as "2 min ago" too
        computers() { this.now = Date.now(); },
        filters(filters) { localStorage.setItem(PROJECT_FILTERS, filters); },
    },

    mounted() {
        this.timer = setInterval(this.follow, 60000);
        document.addEventListener('visibilitychange', this.follow);
    },
    beforeUnmount() {
        clearInterval(this.timer);
        document.removeEventListener('visibilitychange', this.follow);
    },

    methods: {
        // What is known at once, and then what the computers say now
        async load() {
            this.error = '';
            // On their own, as they don't need the computers
            if (!WishLists.lists.length) WishLists.load().catch(() => { this.error = 'The wish lists could not be loaded.'; });
            try {
                this.show((await ApiService.projects.get()).data);
            } catch (e) {
                this.error = 'The projects could not be loaded.';
                return;
            }
            // The server watches them, unless that is turned off
            const old = (c) => !c.read_at ? !c.error : !this.watch && Date.now() - new Date(c.read_at) > 10 * 60000;
            if (this.computers.some(old)) this.refresh();
        },
        // While the page is open, whether the server has read something new
        async follow() {
            this.now = Date.now();
            if (this.$root.activeTab !== 'projects' || document.hidden || this.reading || !this.computers?.length) return;
            const key = (list) => JSON.stringify(list.map(c => [c.id, c.read_at, c.error]).sort((a, b) => a[0] - b[0]));
            try {
                const { data } = await ApiService.projects.getStatus();
                if (key(data.computers) !== key(this.computers) && !this.reading) this.show((await ApiService.projects.get()).data);
            } catch (e) { /* the next time */ }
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
        show({ computers, today, on, minutes }) {
            this.on = on;
            this.watch = minutes;
            this.today = today;
            this.computers = computers;
            if (!computers.some(c => c.name === this.computer)) this.computer = '';
        },

        // The ones to work on first, in the order that the forecast takes them
        projects(computer) {
            const order = { this_season: 0, next_season: 0, unknown: 0, partly: 0, waiting: 1, never: 2, off: 3, empty: 3, done: 4 };
            return computer.projects.filter(p => this.which === 'all' || p.state === 'active').sort((a, b) =>
                (a.state !== 'active') - (b.state !== 'active') || (order[a.verdict] ?? 0) - (order[b.verdict] ?? 0) || b.priority - a.priority
                || this.days(a) - this.days(b) || a.name.localeCompare(b.name));
        },
        toggle(project) { this.open = this.open.includes(project.id) ? this.open.filter(id => id !== project.id) : [...this.open, project.id]; },
        // A project's only target is open at once
        targetOpen(project, target) { return this.targets[`${project.id} ${target.name}`] ?? project.parts.length === 1; },
        toggleTarget(project, target) { this.targets[`${project.id} ${target.name}`] = !this.targetOpen(project, target); },
        // The targets that are left, if each has a season of its own
        parts(project) {
            const planned = project.apart ? project.parts.filter(t => t.season) : [], left = planned.filter(t => t.left);
            return project.apart ? (left.length ? left : planned) : [project];
        },
        others(computer) { return this.which === 'all' ? 0 : computer.projects.filter(p => p.state !== 'active').length; },
        // Not imaged any more
        dim(p) { return p.state !== 'active' || p.active === false || ['done', 'off'].includes(p.verdict); },
        days(project) { return Math.min(999, ...this.parts(project).map(p => p.season?.days ?? 999)); },
        overlay({ id }) { this.overlays = this.overlays.includes(id) ? this.overlays.filter(other => other !== id) : [...this.overlays, id]; },
        imported({ id }, projects) {
            this.overlays = this.overlays.filter(other => other !== id);
            this.show(projects);
        },
        percent(part, whole) { return `${whole ? Math.min(100, part / whole * 100) : 0}%`; },

        read(computer) {
            if (!computer.read_at) return computer.error || 'Not read yet';
            const minutes = Math.round((this.now - new Date(computer.read_at)) / 60000);
            const ago = minutes < 1 ? 'just now' : minutes < 60 ? `${minutes} min ago` : new Date(computer.read_at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
            return computer.offline ? `Offline, last read ${ago}` : `Last read ${ago}`;
        },
        // By the clock of N.I.N.A.'s computer. Only a plan that isn't over yet
        tonight(computer) {
            if (computer.profile && !computer.profile.in_use) return 'This profile isn\'t in use';
            if (!computer.tonight) return 'Not known';
            const plan = computer.tonight.filter(part => part.end.slice(0, 10) >= this.today);
            return plan.map(part => `${part.name} ${part.start.slice(11, 16)}–${part.end.slice(11, 16)}`).join(', ') || 'Nothing planned';
        },
        pace(computer) {
            if (!computer.profiles.length) return 'Not known';
            if (!computer.pace) return computer.profiles.some(p => p.camera) ? 'Not enough frames yet to know the pace' : 'Not known, as AstroCat doesn\'t know the camera and telescope. Choose them on the Configuration page';
            return `About ${computer.pace.week} h a week and ${computer.pace.night} h a night${computer.profile && computer.profiles.length > 1 ? ', with all profiles' : ''}. ${projectHours(computer.left)} left.`;
        },
        horizonCaution({ name, horizon }) {
            if (horizon.apart) {
                const { side, azimuth, theirs, ours, walls, minor } = horizon.apart;
                if (minor && !walls) return `N.I.N.A.'s horizon on ${name} differs from ${horizon.name} here in a few narrow stretches, most of all in the ${side}. At azimuth ${azimuth}° it is ${theirs}° in N.I.N.A. and ${ours}° here. This page uses N.I.N.A.'s.`;
                if (walls) return `N.I.N.A. on ${name} has the same points as ${horizon.name} here, but turns its walls into slopes. At azimuth ${azimuth}°, in the ${side}, that is ${theirs}° instead of ${ours}°. This page uses N.I.N.A.'s.`;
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
        // The longest of its targets
        needBar(project) { return this.parts(project).map(this.partNeed).filter(Boolean).sort((a, b) => parseFloat(b.width) - parseFloat(a.width))[0]; },
        partNeed(project) {
            if (project.verdict === 'this_season') return { width: `${Math.max(1, this.x(project.finish))}%`, background: '#1e40af' };
            if (project.verdict === 'next_season') return { width: project.season.all_year ? '100%' : `${Math.max(1, this.x(project.season.last))}%`, background: '#b45309' };
            return null;
        },
        verdict(p) {
            if (p.state !== 'active') return { text: { draft: 'Draft', inactive: 'Inactive', closed: 'Closed' }[p.state] || p.state, color: '#4b5563', why: p.verdict === 'done' ? 'Goal reached' : `${projectHours(p.left)} left` };
            const ends = p.season && !p.season.all_year && p.season.now ? `season ends ${projectDate(p.season.last)}` : '';
            switch (p.verdict) {
                case 'done': return { text: 'Goal reached', color: '#166534', why: 'Still active in Target Scheduler' };
                case 'off': return { text: 'Nothing to take', color: '#4b5563', why: 'All of it is turned off or not used' };
                case 'empty': return { text: 'No exposure plans', color: '#4b5563', why: '' };
                case 'never': return { text: 'Never high enough', color: '#b91c1c', why: 'With its horizon and offset' };
                case 'waiting': return { text: 'Out of season', color: '#4b5563', why: `Starts ${projectDate(p.starts || p.season.first)}` };
                case 'partly': return { text: 'Partly in season', color: '#374151', why: `${p.now} of ${p.of} targets` };
                case 'this_season': return { text: 'Finishes this season', color: '#1e40af', why: [`About ${projectDate(p.finish)}`, ends].filter(Boolean).join(', ') };
                case 'next_season': return { text: 'Needs another season', color: '#92400e', why: [`${projectHours(p.short)} short`, ends].filter(Boolean).join(', ') };
                default: return { text: ends ? ends[0].toUpperCase() + ends.slice(1) : 'In season', color: '#374151', why: '' };
            }
        },
        nights(p) { return p.nights ? `needs ${p.nights} ${p.nights === 1 ? 'night' : 'nights'}` : ''; },
        // Only here: Target Scheduler's API doesn't say which exposure plans are turned off
        async usePlan(computer, target, plan) {
            if (this.saving) return;
            const { template, filter, exposure, used } = plan;
            this.saving = true;
            this.error = '';
            plan.used = !used;  // the hours follow with the answer
            try {
                this.show((await ApiService.projects.usePlan(computer.id, { target: target.id, template, filter, exposure, used: !used })).data);
            } catch (e) {
                plan.used = used;
                this.error = e.response?.status === 404 ? 'This exposure plan isn\'t in Target Scheduler any more. Press Refresh.' : 'This could not be saved.';
            } finally {
                this.saving = false;
            }
        },
        plan(e) { return `${e.taken} of ${e.desired}` + (!e.used ? ', not used' : e.left ? `, ${e.left} left` : ''); },
        isMosaic(p) { return p.mosaic && p.targets.length > 1; },
        // All panels as one target, named by what their names have in common
        openMosaic(computer, project, { targets } = project) {
            const names = targets.map(t => t.name), first = names[0];
            let n = 0;
            while (n < first.length && names.every(name => name[n] === first[n])) n++;
            const name = first.slice(0, n).replace(/[\s\-_(#]*(panel|pane|p)?[\s\-_(#]*$/i, '') || project.name;
            const mosaic = targets.map(({ ra, dec, rotation }) => ({ ra, dec, rotation })), { ra, dec } = mosaicAxes(mosaic);
            const { telescope, camera } = computer.profiles.find(p => p.name === project.profile) || {};
            this.$root.openPlanner({ key: null, name, ra, dec, mosaic, telescope, camera });
        },
        openPlanner(target) { this.$root.openPlanner({ key: null, name: target.name, ra: target.ra, dec: target.dec }); },
    },

    template: `
        <div class="projects">
            <div class="flex flex-wrap items-center gap-3 mb-4">
                <h2 class="text-2xl font-bold text-gray-800 mr-3">Projects</h2>
                <dash-switch v-if="on && (computers || error)" v-model="view" :options="views" label="Page"></dash-switch>
            </div>
            <div v-if="view === 'computers' && computers?.length" class="flex flex-wrap items-center gap-3 mb-5">
                <p class="text-sm text-gray-600" style="flex: 1 1 300px">{{ summary }}</p>
                <dash-switch v-if="computers.length > 1" v-model="computer" :options="choices" label="Computer"></dash-switch>
                <dash-switch v-model="which" :options="[['active', 'Active'], ['all', 'All states']]" label="Projects to show"></dash-switch>
                <button type="button" class="dash-button" :disabled="reading" @click="refresh">{{ reading ? 'Reading…' : 'Refresh' }}</button>
            </div>
            <p v-if="error" role="alert" class="mb-4 text-red-700">{{ error }}</p>
            <p v-if="!computers && !error" class="text-gray-600">Loading…</p>
            <p v-if="!on" class="bg-white rounded-lg shadow-md p-5 text-gray-700">This page shows the projects of Target Scheduler in N.I.N.A. It's turned off. You can turn it on under Target Scheduler on the <a href="/?tab=configuration" class="underline" @click.exact.prevent="$root.changeTab('configuration')">Configuration page</a>.</p>
            <planner-wishes v-else-if="view === 'wishes' && (computers || error) && list" :computers="computers || []"></planner-wishes>
            <section v-else-if="computers && !computers.length" class="bg-white rounded-lg shadow-md p-5">
                <h3 class="text-lg font-bold text-gray-800">No computers yet</h3>
                <p class="mt-1 text-gray-600">Add the computers that run N.I.N.A. with Target Scheduler on the <a href="/?tab=configuration" class="underline" @click.exact.prevent="$root.changeTab('configuration')">Configuration page</a>, and turn on Target Scheduler's API in the preferences of the profile that you use.</p>
            </section>

            <template v-if="computers && view === 'computers'">
            <section v-for="c in shown" :key="c.id" class="bg-white rounded-lg shadow-md p-5 mb-5" :aria-label="c.name">
                <div class="flex flex-wrap gap-x-8 gap-y-3 mb-3 text-sm">
                    <div style="flex: 1 1 200px"><h3 class="text-lg font-bold text-gray-800">{{ c.name }}</h3><p class="text-gray-600">{{ read(c) }}</p>
                        <select v-if="c.profiles.length > 1" :value="c.profile?.name || ''" @change="profiles[c.id] = $event.target.value" class="dash-button small projects-profile" :aria-label="'Profile on ' + c.name">
                            <option value="">All profiles</option>
                            <option v-for="p in c.profiles" :key="p.name" :value="p.name">{{ p.name }}</option>
                        </select></div>
                    <div style="flex: 2 1 300px"><strong>Tonight</strong><p class="text-gray-600">{{ tonight(c) }}</p></div>
                    <div style="flex: 1 1 240px"><strong>Average pace</strong><p class="text-gray-600">{{ pace(c) }}</p></div>
                </div>
                <p v-if="c.error && c.read_at && !c.offline" class="project-caution">{{ c.error }}<template v-if="c.projects.length"> This is what it had when it was last read.</template></p>
                <p v-if="c.projects.length && horizonCaution(c)" class="project-caution" :class="{ quiet: c.horizon.apart?.minor && !c.horizon.apart.walls }">{{ horizonCaution(c) }} <button v-if="c.horizon.apart" type="button" class="link" :aria-expanded="overlays.includes(c.id)" @click="overlay(c)">{{ overlays.includes(c.id) ? 'Hide the chart' : 'Compare or import' }}</button></p>
                <horizon-overlay v-if="c.horizon.apart && overlays.includes(c.id)" :computer="c" @imported="imported(c, $event)"></horizon-overlay>

                <p v-if="c.error && !c.read_at && !c.offline" class="project-caution">{{ c.error }}</p>
                <p v-if="!projects(c).length && c.read_at && (!c.error || c.offline)" class="text-sm text-gray-600">No active projects.</p>
                <template v-if="projects(c).length">
                <div class="project-row project-head" aria-hidden="true">
                    <span class="name">Project</span><span class="taken">Taken</span>
                    <span class="season months"><span v-for="m in months" :key="m.name" :style="{ flex: m.days + ' 1 0' }">{{ m.name }}</span></span>
                    <span class="verdict">This season</span>
                </div>
                <div v-for="p in projects(c)" :key="p.id" class="project" :class="{ dim: dim(p) }">
                    <div class="project-row">
                        <button type="button" class="name" :aria-expanded="open.includes(p.id)" @click="toggle(p)">
                            <span class="arrow" aria-hidden="true">{{ open.includes(p.id) ? '▾' : '▸' }}</span>
                            <span><strong>{{ p.name }}</strong><span v-if="p.cautions.length" class="project-mark">Check horizon</span><span v-if="p.templates_on.length" class="project-mark">Template turned on</span><small>{{ p.profile }}<template v-if="isMosaic(p)"> · {{ p.targets.length }} panels</template></small></span>
                        </button>
                        <div class="taken"><div class="project-bar"><i :style="{ width: percent(p.taken, p.goal) }"></i></div><small>{{ projectHours(p.taken) }} of {{ projectHours(p.goal) }}<template v-if="nights(p)">, {{ nights(p) }}</template></small></div>
                        <div class="season" aria-hidden="true"><i v-for="(bar, i) in parts(p).map(seasonBar).filter(Boolean)" :key="i" class="open" :style="bar"></i><i v-if="p.state === 'active' && needBar(p)" class="need" :style="needBar(p)"></i></div>
                        <div class="verdict"><strong :style="{ color: verdict(p).color }">{{ verdict(p).text }}</strong><span v-if="p.closing" class="project-mark">Closing soon</span><small>{{ verdict(p).why }}</small></div>
                    </div>
                    <div v-if="open.includes(p.id)" class="project-detail">
                        <p v-if="isMosaic(p)" class="mb-3"><button type="button" class="link" @click="openMosaic(c, p)">Open the whole mosaic in Planner</button></p>
                        <p v-for="name in p.templates_on" :key="name" class="project-caution">The template {{ name }} is turned on, so Target Scheduler can image it. Turn it off there, as templates aren't listed here.</p>
                        <p v-for="caution in p.cautions" :key="caution" class="project-caution">{{ caution }}</p>
                        <div v-for="t in p.parts" :key="t.name" class="project-target" :class="{ dim: dim(t) }">
                            <div class="project-row">
                                <div class="name"><button type="button" :aria-expanded="targetOpen(p, t)" @click="toggleTarget(p, t)"><span class="arrow" aria-hidden="true">{{ targetOpen(p, t) ? '▾' : '▸' }}</span><span><strong>{{ t.name }}</strong><template v-if="t.mosaic"> · {{ t.targets.length }} panels{{ t.active && t.targets.some(one => !one.active) ? ', ' + t.targets.filter(one => !one.active).length + ' turned off' : '' }}</template></span></button>
                                    <button v-if="t.mosaic" type="button" class="link" @click="openMosaic(c, p, t)">Open the mosaic in Planner</button>
                                    <button v-else type="button" class="link" :aria-label="'Open ' + t.name + ' in Planner'" @click="openPlanner(t.targets[0])">{{ isMosaic(p) ? 'Open this panel' : 'Open in Planner' }}</button></div>
                                <div class="taken"><div class="project-bar"><i :style="{ width: percent(t.taken, t.goal) }"></i></div><small>{{ projectHours(t.taken) }} of {{ projectHours(t.goal) }}<template v-if="nights(t)">, {{ nights(t) }}</template></small></div>
                                <div class="season" aria-hidden="true"><i v-if="seasonBar(t)" class="open" :style="seasonBar(t)"></i><i v-if="t.state === 'active' && partNeed(t)" class="need" :style="partNeed(t)"></i></div>
                                <div class="verdict"><strong v-if="!t.active" style="color: #4b5563">Turned off</strong><strong v-else-if="t.verdict === 'off'" style="color: #4b5563">No plans in use</strong><strong v-else-if="t.verdict === 'done'" style="color: #166534">Goal reached</strong><template v-else-if="p.apart && p.state === 'active'"><strong :style="{ color: verdict(t).color }">{{ verdict(t).text }}</strong><span v-if="t.closing" class="project-mark">Closing soon</span><small>{{ verdict(t).why }}</small></template></div>
                            </div>
                            <template v-if="targetOpen(p, t)">
                            <template v-for="one in t.targets" :key="one.name">
                            <p v-if="t.mosaic" class="project-panel"><strong>{{ one.name }}</strong><template v-if="!one.active"> (turned off)</template> <button type="button" class="link" :aria-label="'Open ' + one.name + ' in Planner'" @click="openPlanner(one)">Open this panel</button></p>
                            <div v-for="(e, i) in one.plans" :key="i" class="project-plan" :class="{ unused: !e.used }">
                                <span class="template">{{ e.template }}</span><span class="exposure">{{ e.filter }}, {{ e.exposure }} s</span>
                                <span class="project-bar"><i :style="{ width: percent(e.taken, e.desired) }"></i></span><span class="count">{{ plan(e) }}</span><button type="button" class="link" :aria-label="(e.used ? 'Not used: ' : 'Use again: ') + e.template + ', ' + e.exposure + ' s, ' + one.name" :title="e.used ? 'Leave it out of the hours here, for example because it is turned off in Target Scheduler' : ''" @click="usePlan(c, one, e)">{{ e.used ? 'Not used' : 'Use again' }}</button>
                            </div>
                            <p v-if="!one.plans.length" class="project-plan text-gray-600">No exposure plans.</p>
                            </template>
                            </template>
                        </div>
                    </div>
                </div>
                </template>
                <p v-if="others(c)" class="mt-3 text-sm text-gray-600">{{ others(c) === 1 ? '1 more project is' : others(c) + ' more projects are' }} inactive, closed or a draft. <button type="button" class="link" @click="which = 'all'">Show all states</button></p>
            </section>
            <p v-if="shown.some(c => c.read_at)" class="text-sm text-gray-600 max-w-4xl">Light blue is the season that's left, with the horizon and offset of each project. Targets that aren't panels of a mosaic have a season each. The darker bar is when a project should be finished at the average pace of the last 120 days. All profiles of a computer share its nights: a higher priority goes first, and then the project whose season ends first. Nights are counted as if there was nothing else to take. Taken frames count before Target Scheduler has graded them.</p>
            </template>

        </div>
    `,
};
