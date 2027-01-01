/**
 * Planner: when a target can be imaged, over a year and in one night.
 */

const PLANNER_LIST = 'fitscat_planner_list';  // the list that was open last
const PLANNER_RIG = 'fitscat_planner_rig';  // the telescope and camera that were chosen last
const PLANNER_HORIZONS = 'fitscat_planner_horizons';  // the horizon that was chosen last at each location
const PLANNER_EARLIEST = '2000-01-01';  // night to look back at

const PlannerTab = {
    components: { 'season-chart': SeasonChart, 'night-chart': NightChart, 'planner-suggestions': PlannerSuggestions, 'dash-picture': DashPicture, 'planner-framing': PlannerFraming, 'planner-wishes': PlannerWishes, 'planner-forecast': PlannerForecast },

    data: () => ({
        lists: [], listId: null, rig: null,
        PLANNER, PLANNER_EARLIEST, plannerHours, AstroBin,
        site: null, sites: null, edits: 0, horizons: {}, sky: null, forecast: null, forecastError: '', gear: null, first: '', limits: null, saved: null,
        text: '', matches: [], open: false, marked: 0,
        target: null, start: '', date: '', season: null, night: null, framing: false, wishes: [], wish: null, saving: false, error: '',
    }),

    computed: {
        list() { return this.lists.find(l => l.id === this.listId) || this.lists[0]; },
        listed() { return this.wishes.filter(w => w.list_id === this.list?.id); },
        active() { return this.$root.activeTab === 'planner'; },
        changed() { return this.limits && JSON.stringify(this.limits) !== JSON.stringify(this.saved); },
        // Without one, the lowest altitude is the same all around
        horizon() { return this.site?.horizons.find(h => h.id === this.horizons[this.site.id]) || null; },
        // A horizon can take the place of the lowest altitude
        lowest() { return !this.horizon || this.horizon.with_lowest ? this.limits.altitude : null; },
        above() {
            const { horizon, lowest } = this;
            if (!horizon) return `above ${lowest}°`;
            return `${horizon.offset ? `at least ${horizon.offset}° ` : ''}above ${horizon.name}${lowest === null ? '' : ` and above ${lowest}°`}`;
        },
        // The browser marks what is wrong, and nothing is asked until it is right
        valid() {
            const l = this.limits;
            const within = (value, low, high) => typeof value === 'number' && value >= low && value <= high;
            return this.site && l && (this.lowest === null || within(l.altitude, 0, 85)) && within(l.hours, 0, 16)
                && within(l.moon_distance, 0, 180) && within(l.moon_width, 1, 15) ? { site: this.site.id, horizon: this.horizon?.id, start: this.start, ...l, altitude: this.lowest ?? this.saved.altitude, edits: this.edits } : null;
        },
        question() { return this.target && this.valid ? { ra: this.target.ra, dec: this.target.dec, ...this.valid } : null; },
        // What is already in the catalog of this target
        imaged() { return this.target && this.$root.targets.find(t => t.key === this.target.key); },
        // One's own picture if there is one, or else the survey, with some sky around the target
        picture() {
            if (this.imaged) return this.$root.thumbnail.target(this.imaged.key);
            const { frame, size } = this.target, long = Math.min(600, Math.max(30, (size || 0) * 1.6));
            return plannerPicture(this.target, frame?.width || long, frame?.height || long * 2 / 3);
        },
        // AstroBin finds names, not positions
        searched() { return this.target.name === 'Position' ? '' : AstroBin.search(this.target.name); },
        aladin() {
            const { ra, dec, size } = this.target;
            return aladinAddress(ra, dec, (size || 0) / 60 * 1.6);
        },
        details() {
            const { common, kind, size, mag, ra, dec } = this.target;
            return [common, kind, size && `${size}′`, mag && `magnitude ${mag}`, `RA ${this.sexagesimal(ra / 15, 'h')}, Dec ${this.sexagesimal(dec, '°')}`].filter(Boolean).join(' · ');
        },
        summary() {
            const { season, highest } = this.season;
            const day = plannerDay;
            if (!season) {
                if (highest < (this.lowest ?? 0)) return highest <= 0 ? 'It never rises at your site.' : `It never gets higher than ${Math.round(highest)}° at your site.`;
                return `No night of the year has ${plannerHours(this.limits.hours)} of it.`;
            }
            const best = `Best around ${day(season.best)}, with up to ${plannerHours(season.hours)} a night.`;
            if (season.all_year) return `In season all year. ${best}`;
            // Under way now, so the start is the next one
            if (season.first > season.last || season.first === this.start) {
                return `In season now, until ${day(season.last)}${season.first > season.last ? ` and again from ${day(season.first)}` : ''}. ${best}`;
            }
            return `In season from ${day(season.first)} to ${day(season.last)}. ${best}`;
        },
        months() {
            const months = {};
            for (const n of this.season.nights) {
                const month = months[n.date.slice(0, 7)] ??= { key: n.date.slice(0, 7), nights: 0, good: 0, clear: 0, moonlit: 0, highest: -90 };
                month.nights++;
                month.good += n.clear > 0 && n.clear >= this.limits.hours;
                month.clear += n.clear;
                month.moonlit += n.moonlit;
                month.highest = Math.max(month.highest, n.highest ?? -90);
            }
            return Object.values(months);
        },
        tonight() {
            const n = this.night, facts = [];
            const spans = (list) => list.map(([a, b]) => `${plannerTime(a)} to ${plannerTime(b)}`).join(' and ');
            if (n.clear.length) facts.push(['Usable', `${plannerHours(n.clear_hours)}, ${spans(n.clear)}`]);
            else facts.push(['Usable', n.dark.length ? 'Not this night' : 'It does not get dark enough']);
            if (this.outlook) facts.push(['Forecast', this.outlook]);
            if (n.moonlit.length) facts.push(['Moon too close', `${plannerHours(n.moonlit_hours)}, ${spans(n.moonlit)}`]);
            if (n.dark.length) facts.push(['Dark', spans(n.dark)]);
            if (n.highest) facts.push(['Highest', n.highest.altitude > 0 ? `${n.highest.altitude}° at ${plannerTime(n.highest.time)}` : 'Below the horizon all night']);
            facts.push(['Moon', `${n.moon_lit}% lit, ${n.moon_distance}° away, ${n.moon_up.length ? 'up ' + spans(n.moon_up) : 'down all night'}`]);
            return facts;
        },
        // How much of the usable time is good in the forecast
        outlook() {
            const { night, forecast } = this;
            if (!forecast || !night.clear.length) return '';
            const times = night.times.map(t => Date.parse(t)), usable = night.clear.map(span => span.map(t => Date.parse(t)));
            const spans = [];
            let known = 0, all = 0, good = 0, going = false;
            times.forEach((time, i) => {
                const inside = usable.some(([a, b]) => time >= a && time < b), quality = inside ? forecastAt(forecast, time)?.quality ?? null : null;
                all += inside;
                known += quality !== null;
                const now = quality === FORECAST_GOOD;
                if (now && !going) spans.push([night.times[i], null]);
                if (going && !now) spans[spans.length - 1][1] = night.times[i];
                going = now;
                good += now;
            });
            if (!known) return '';
            if (going) spans[spans.length - 1][1] = night.times[night.times.length - 1];
            const rest = known < all ? '. The forecast covers only part of the usable time' : '';
            return (good ? `${plannerHours(good / 12)} of it clear, ${spans.map(([a, b]) => `${plannerTime(a)} to ${plannerTime(b)}`).join(' and ')}` : 'No clear hours in the usable time') + rest;
        },
        lastDate() { return this.season?.nights[this.season.nights.length - 1].date; },
    },

    watch: {
        listId(id) { localStorage.setItem(PLANNER_LIST, id); },
        active: { immediate: true, handler(active) { if (active) this.gear ? this.refresh() : this.load(); } },
        '$root.plannerTarget'(target) {
            if (!target) return;
            const { mosaic, telescope, camera } = target;
            this.choose({ ...this.own(target), ...(mosaic && { mosaic, telescope, camera }) });
            if (mosaic) this.framing = true;
        },
        question(question, before) { if (question && JSON.stringify(question) !== JSON.stringify(before)) this.later('calculate', this.calculate, before?.ra === question.ra ? 300 : 0); },
        date() { this.calculateNight(); },
        text() { if (this.open) this.later('search', this.search, 200); },
    },

    methods: {
        plannerDay,

        later(name, call, wait) {
            this.timers ??= {};
            clearTimeout(this.timers[name]);
            this.timers[name] = setTimeout(call, wait);
        },

        async load() {
            try {
                const { limits, gear, ...places } = (await ApiService.planner.get()).data;
                this.saved = { ...limits };
                this.limits = { ...limits };
                this.horizons = JSON.parse(localStorage.getItem(PLANNER_HORIZONS) || '{}');
                this.useSites(places);
                if (!this.site) return;
                Object.assign(this, (await ApiService.planner.getWishes()).data);
                this.listId = Number(localStorage.getItem(PLANNER_LIST));
                const { telescope, camera } = JSON.parse(localStorage.getItem(PLANNER_RIG) || '{}');
                if (gear.telescopes.includes(telescope) && gear.cameras.includes(camera)) Object.assign(gear, { telescope, camera });
                this.gear = gear;
            } catch (error) {
                this.error = this.message(error);
            }
        },

        // The locations can have changed on the Configuration page
        async refresh() {
            try {
                const { sites } = (await ApiService.planner.get()).data;
                this.horizons = JSON.parse(localStorage.getItem(PLANNER_HORIZONS) || '{}');
                if (JSON.stringify(sites) !== JSON.stringify(this.sites)) this.useSites({ sites });
                else this.loadForecast();
            } catch (error) {
                this.error = this.message(error);
            }
        },

        useSites({ sites }) {
            this.sites = sites;
            this.edits++;  // the same location or horizon can give other hours now
            this.useSite(sites.find(s => s.id === this.site?.id) || sites[0] || null);
        },

        useSite(site) {
            const { id, night } = this.site || {};
            this.site = site;
            this.loadForecast();
            if (site && (site.id !== id || site.night !== night)) this.start = this.date = this.first = site.night;
        },

        // The server only asks for a new chart after a while
        async loadForecast() {
            const { site } = this, same = this.forecast?.site === site?.id;
            if (!same || !site?.forecast) this.forecast = null;
            this.forecastError = '';
            if (site) ApiService.planner.getTonight(site.id).then(({ data }) => { if (site === this.site) this.sky = data; }, () => {});
            if (!site?.forecast) return;
            try {
                const { data } = await ApiService.planner.getForecast(site.id);
                if (site === this.site) this.forecast = { ...data, site: site.id };
            } catch (error) {
                if (site !== this.site) return;
                this.forecast = null;
                this.forecastError = this.message(error);
            }
        },

        useHorizon(id) {
            this.horizons = { ...this.horizons, [this.site.id]: id };
            localStorage.setItem(PLANNER_HORIZONS, JSON.stringify(this.horizons));
        },

        message(error) { return error.response?.data?.detail?.toString() || error.message; },

        sexagesimal(value, unit) {
            const minutes = Math.round(Math.abs(value) * 60);
            return `${value < 0 ? '−' : ''}${Math.floor(minutes / 60)}${unit} ${String(minutes % 60).padStart(2, '0')}${unit === 'h' ? 'm' : '′'}`;
        },

        own(target) { return { key: target.key, name: target.name, ra: target.ra, dec: target.dec, hours: target.hours }; },

        async search() {
            const text = this.text.trim(), plain = (s) => s.toLowerCase().replace(/[\W_]/g, '');
            if (!text) { this.matches = []; return; }
            const own = this.$root.targets.filter(t => t.ra !== null && plain(text) && plain(t.name).startsWith(plain(text))).slice(0, 6);
            try {
                const found = (await ApiService.planner.findObjects(text)).data;
                if (text !== this.text.trim()) return;
                const names = new Set(own.map(t => plain(t.name)));
                // One's own target is centered as it was framed, and the catalog knows its size
                const known = (t) => found.find(o => plain(o.name) === plain(t.name));
                this.matches = [...own.map(t => ({ ...known(t), ...this.own(t) })), ...found.filter(o => !names.has(plain(o.name)))]
                    .sort((a, b) => (plain(b.name) === plain(text)) - (plain(a.name) === plain(text)));
                this.marked = 0;
            } catch (error) {
                this.error = this.message(error);
            }
        },

        onKey(event) {
            if (event.key === 'Escape') { this.open = false; return; }
            const by = { ArrowDown: 1, ArrowUp: -1 }[event.key];
            if (by && this.matches.length) {
                event.preventDefault();
                this.marked = (this.marked + by + this.matches.length) % this.matches.length;
            } else if (event.key === 'Enter') {
                event.preventDefault();
                this.pickMarked();
            }
        },

        async pickMarked() {
            // Enter can come before the list does
            clearTimeout(this.timers?.search);
            const marked = this.marked;
            await this.search();
            const match = this.matches[marked] || this.matches[0];
            if (match) this.choose(match);
        },

        choose(match) {
            this.open = false;
            this.wish = null;
            this.target = match;
            this.text = match.name === 'Position' ? this.text : match.name;
        },

        // Back to the suggestions
        clear() {
            this.target = this.season = this.night = this.wish = null;
            this.text = '';
            this.error = '';
        },

        openWish(wish) {
            this.choose({ ...wish.target });
            this.wish = wish;
            this.framing = true;
            this.date = this.start;
            window.scrollTo(0, 0);
        },

        async saveWish(values, wish = null) {
            // A double click would add it twice
            if (this.saving) return;
            this.saving = true;
            try {
                this.error = '';
                const saved = (await ApiService.planner.saveWish(values, wish?.id)).data;
                this.wishes = wish ? this.wishes.map(w => w.id === saved.id ? saved : w) : [...this.wishes, saved];
                return saved;
            } catch (error) {
                this.error = this.message(error);
            } finally {
                this.saving = false;
            }
        },

        // The framing that is open belongs to the wish list from now on
        async saveFraming(values) {
            const { target } = this, saved = await this.saveWish(values, this.wish);
            if (saved) this.listId = saved.list_id;
            if (saved && target === this.target) this.wish = saved;
        },

        // Targets that are typed in are framed with it too
        keepRig(rig) {
            Object.assign(this.gear, rig);
            localStorage.setItem(PLANNER_RIG, JSON.stringify(rig));
        },

        // The suggestions change to the equipment of the list, if it has targets
        openList(list) {
            this.listId = list.id;
            this.rig = this.listed[this.listed.length - 1] || this.rig;
        },

        async saveList(name, list = null) {
            try {
                this.error = '';
                const saved = (await ApiService.planner.saveWishList({ name }, list?.id)).data;
                this.lists = list ? this.lists.map(l => l.id === saved.id ? saved : l) : [...this.lists, saved];
                this.listId = saved.id;
            } catch (error) {
                this.error = this.message(error);
            }
        },

        async removeList(list) {
            try {
                this.error = '';
                await ApiService.planner.removeWishList(list.id);
                this.lists = this.lists.filter(l => l.id !== list.id);
                this.wishes = this.wishes.filter(w => w.list_id !== list.id);
                this.listId = this.lists[0].id;
            } catch (error) {
                this.error = this.message(error);
            }
        },

        async removeWish(wish) {
            try {
                this.error = '';
                await ApiService.planner.removeWish(wish.id);
                this.wishes = this.wishes.filter(w => w.id !== wish.id);
            } catch (error) {
                this.error = this.message(error);
            }
        },

        suggest(target, date) {
            this.choose(target);
            this.date = date;
            window.scrollTo(0, 0);
        },

        async calculate() {
            const question = this.question;
            if (!question) return;
            try {
                this.error = '';
                const season = (await ApiService.planner.getSeason(question)).data;
                if (question !== this.question) return;
                this.season = season;
                await this.calculateNight();
            } catch (error) {
                this.error = this.message(error);
            }
        },

        async calculateNight() {
            const { question, date } = this;
            if (!question || !date) return;
            try {
                const night = (await ApiService.planner.getNight(date, question)).data;
                if (question === this.question && date === this.date) this.night = night;
            } catch (error) {
                this.error = this.message(error);
            }
        },

        move(days) {
            const day = new Date(`${this.date}T12:00:00Z`);
            day.setUTCDate(day.getUTCDate() + days);
            const date = day.toISOString().slice(0, 10);
            if (date >= PLANNER_EARLIEST && date <= this.lastDate) this.date = date;
        },

        async saveLimits() {
            try {
                this.saved = (await ApiService.planner.saveLimits(this.limits)).data;
                this.limits = { ...this.saved };
            } catch (error) {
                this.error = this.message(error);
            }
        },
    },

    template: `
        <div class="planner">
            <section class="bg-white rounded-lg shadow-md p-5 mb-5">
                <div class="planner-top">
                <h2 class="title text-xl font-bold text-gray-800">Planner</h2>
                <div class="places flex flex-wrap items-end gap-4 min-w-0">
                    <label v-if="site">Location<select :value="site.id" @change="useSite(sites.find(s => s.id === Number($event.target.value)))">
                        <option v-for="s in sites" :key="s.id" :value="s.id">{{ s.name }}{{ s.is_default && sites.length > 1 ? ' (default)' : '' }}</option>
                    </select></label>
                    <label v-if="site">Horizon<select :value="horizon?.id || ''" @change="useHorizon(Number($event.target.value) || null)">
                        <option value="">Fixed altitude</option>
                        <option v-for="h in site.horizons" :key="h.id" :value="h.id">{{ h.name }}</option>
                    </select></label>
                </div>
                <p v-if="sites && !site" class="limits text-gray-700">The planner needs to know where you image from. None of your light frames has it in the header, so please add a location on the <a href="/?tab=configuration" class="underline" @click.prevent="$root.changeTab('configuration')">Configuration page</a>.</p>
                <div v-else class="limits min-w-0">
                <div class="flex flex-wrap items-end gap-4">
                    <div v-if="site" class="planner-search">
                        <label for="planner-target">Target</label>
                        <input id="planner-target" v-model="text" type="search" autocomplete="off" placeholder="Name, or RA and Dec" role="combobox"
                               aria-controls="planner-matches" :aria-expanded="open && matches.length > 0" :aria-activedescendant="open && matches.length ? 'planner-match-' + marked : null"
                               @input="open = true" @focus="$event.target.select()" @keydown="onKey" @blur="open = false">
                        <ul v-if="open && matches.length" id="planner-matches" role="listbox" aria-label="Targets">
                            <li v-for="(match, i) in matches" :id="'planner-match-' + i" :key="match.key || match.name" role="option" :aria-selected="i === marked"
                                @mousedown.prevent="choose(match)" @mousemove="marked = i">
                                <strong>{{ match.name }}</strong> {{ match.common || match.kind }}
                                <small v-if="match.hours">{{ match.hours }} h so far</small>
                            </li>
                        </ul>
                        <p v-else-if="open && text.trim().length > 2 && !matches.length" class="planner-none">Nothing found with this name</p>
                    </div>
                    <template v-if="limits && site">
                        <label v-if="lowest !== null">Lowest altitude<span><input v-model.number="limits.altitude" type="number" min="0" max="85" step="5" required>°</span></label>
                        <label>Darkness<select v-model="limits.twilight">
                            <option value="astronomical">Astronomical</option><option value="nautical">Nautical</option><option value="civil">Civil</option>
                        </select></label>
                        <label>Hours needed<span><input v-model.number="limits.hours" type="number" min="0" max="16" step="0.5" required>h</span></label>
                        <label title="How far away the moon must be when it is full">Moon distance<span><input v-model.number="limits.moon_distance" type="number" min="0" max="180" step="5" required>°</span></label>
                        <label title="Days before and after full moon when half that distance is enough">Moon width<span><input v-model.number="limits.moon_width" type="number" min="1" max="15" step="1" required>days</span></label>
                        <button v-if="changed" type="button" class="dash-button" :disabled="!valid" @click="saveLimits">Save as my limits</button>
                    </template>
                </div>
                <p v-if="horizon && limits" class="text-sm text-gray-600 mt-3">A target must be {{ above }}.{{ lowest === null ? ' The lowest altitude isn\\'t used.' : '' }} You can change this on the Configuration page.</p>
                <p v-if="limits && site" class="text-sm text-gray-600 mt-3">Moon distance and width work like moon avoidance in Target Scheduler. When the moon is below the horizon, it doesn't count.</p>
                <p v-if="error" class="text-red-700 mt-3" role="alert">{{ error }}</p>
                </div>
                <planner-forecast v-if="sky" class="sky" :sky="sky" :forecast="forecast" :error="forecastError" :pickable="!!target" @pick="date = $event"></planner-forecast>
                </div>
            </section>

            <planner-wishes v-if="gear && list" v-show="!target" :wishes="wishes" :lists="lists" :list="list" @open="openWish" @remove="removeWish"
                            @open-list="openList" @save-list="saveList" @remove-list="removeList"></planner-wishes>

            <planner-suggestions v-if="gear" v-show="!target" :wishes="listed" :list="list" :rig="rig" @rig="keepRig" @wish="saveWish($event)" :gear="gear" :limits="valid" :above="above" :start="first" @pick="suggest" @error="error = message($event)"></planner-suggestions>

            <template v-if="target && season">
                <section class="bg-white rounded-lg shadow-md p-5 mb-5" aria-label="The year">
                    <button v-if="gear" type="button" class="dash-button small float-right" @click="clear">‹ Suggestions</button>
                    <div class="planner-head">
                    <dash-picture :src="picture" :title="imaged ? 'Your picture' : 'Digitized Sky Survey (DSS2), CDS'" alt=""></dash-picture>
                    <div>
                    <h3 class="text-lg font-bold text-gray-800">{{ target.name === 'Position' ? 'This position' : target.name }}</h3>
                    <p class="text-sm text-gray-600">{{ details }}</p>
                    <p v-if="imaged" class="text-sm text-gray-600">You have {{ imaged.hours }} h: {{ imaged.filters.map(f => f.name + ' ' + f.hours + ' h').join(', ') }}</p>
                    <p class="flex flex-wrap gap-4 text-sm mt-1 planner-links">
                        <a v-if="searched" :href="searched" target="_blank" rel="noopener">Search AstroBin</a>
                        <button v-if="gear" type="button" :aria-expanded="framing" @click="framing = !framing">{{ framing ? 'Hide the framing' : 'Frame it' }}</button>
                        <a :href="aladin" target="_blank" rel="noopener">Open in Aladin</a>
                    </p>
                    </div></div>
                    <p class="mt-3 mb-3"><strong>{{ summary }}</strong> <template v-if="season.season">{{ season.good_nights }} nights have enough hours without the moon.</template></p>
                    <season-chart :nights="season.nights" :limit="limits.hours || 0" :selected="date" @pick="date = $event"></season-chart>
                    <div class="planner-legend">
                        <span><i :style="{ background: PLANNER.clear }"></i>Usable hours</span>
                        <span><i :style="{ background: PLANNER.moon }"></i>Moon too close</span>
                        <span><i class="line" :style="{ background: PLANNER.dark }"></i>Darkness</span>
                        <span v-if="limits.hours"><i class="dashes"></i>Hours needed ({{ plannerHours(limits.hours) }})</span>
                        <span>Click a night to see it below</span>
                    </div>
                    <details class="mt-3">
                        <summary>By month</summary>
                        <div class="frame-table-box"><table class="frame-table">
                            <thead><tr><th scope="col" class="total">Month</th><th scope="col">Good nights</th><th scope="col">Usable</th><th scope="col">Moon too close</th><th scope="col">Highest</th></tr></thead>
                            <tbody><tr v-for="month in months" :key="month.key">
                                <th scope="row" class="total">{{ plannerDay(month.key + '-15', { month: 'long', year: 'numeric' }) }}</th>
                                <td>{{ month.good }} of {{ month.nights }}</td><td>{{ Math.round(month.clear) }} h</td><td>{{ Math.round(month.moonlit) }} h</td>
                                <td>{{ month.highest > 0 ? month.highest + '°' : '–' }}</td>
                            </tr></tbody>
                        </table></div>
                    </details>
                </section>

                <planner-framing v-if="framing && gear" :target="target" :gear="gear" :wish="wish" :lists="lists" :list="list" @save="saveFraming" @rig="rig = $event"></planner-framing>

                <section v-if="night" class="bg-white rounded-lg shadow-md p-5" aria-label="One night">
                    <div class="flex flex-wrap items-center gap-2 mb-3">
                        <h3 class="text-lg font-bold text-gray-800 mr-auto">Night of {{ plannerDay(night.date, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }) }}</h3>
                        <button type="button" class="dash-button square small" aria-label="Previous night" :disabled="date <= PLANNER_EARLIEST" @click="move(-1)">‹</button>
                        <input :value="date" type="date" :min="PLANNER_EARLIEST" :max="lastDate" aria-label="Night" @change="$event.target.value && $event.target.validity.valid ? date = $event.target.value : $event.target.value = date">
                        <button type="button" class="dash-button square small" aria-label="Next night" :disabled="date >= lastDate" @click="move(1)">›</button>
                    </div>
                    <night-chart :night="night" :forecast="forecast" :limit="limits.altitude || 0" :name="target.name === 'Position' ? 'Target' : target.name"></night-chart>
                    <div class="planner-legend">
                        <span><i class="line" :style="{ background: PLANNER.clear }"></i>{{ target.name === 'Position' ? 'Target' : target.name }}, thick while usable</span>
                        <span><i class="line" :style="{ background: PLANNER.moon }"></i>Moon</span>
                        <span v-if="night.horizon"><i :style="{ background: PLANNER.ground }"></i>Horizon in its direction</span>
                        <span v-if="night.lowest"><i class="dashes"></i>Altitude it needs</span>
                        <span v-else-if="limits.altitude"><i class="dashes"></i>Lowest altitude ({{ limits.altitude }}°)</span>
                    </div>
                    <p v-if="outlook" class="text-sm text-gray-600 mt-2">In the forecast, green hours are good, amber ones fair and red ones bad. Darker blue is better.</p>
                    <dl class="planner-facts"><template v-for="[name, value] in tonight" :key="name"><dt>{{ name }}</dt><dd>{{ value }}</dd></template></dl>
                    <p class="text-sm text-gray-600 mt-3">Times are for {{ site.name }}, in the time zone {{ site.time_zone.replace(/_/g, ' ') }}. {{ horizon ? 'The horizon is ' + horizon.name + ', and only the middle of the frame is checked against it.' : 'Trees and buildings aren\\'t taken into account.' }}</p>
                </section>
            </template>
        </div>
    `,
};
