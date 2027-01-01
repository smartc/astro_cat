/**
 * In the window of an imaging session or processing set: its frame on the sky survey, its night, and its place in the season.
 */

const SessionSky = {
    // link-elsewhere: the page shows the link to the planner itself, from the event
    props: { kind: String, id: String, target: String, linkElsewhere: Boolean },
    emits: ['planner'],

    data: () => ({ PLANNER, SessionPages, shot: null, state: 'waiting', failed: false }),

    // Worked out when it comes into view
    mounted() {
        this.observer = new IntersectionObserver(([box]) => { if (box.isIntersecting) this.load(); }, { rootMargin: '200px' });
        this.observer.observe(this.$el);
    },
    beforeUnmount() { this.observer.disconnect(); },

    computed: {
        // The part of the map to show, 4 by 3, with some sky around the frames
        box() {
            const { width, height } = this.shot.framing, across = Math.max(width, height * 4 / 3) * 1.2;
            return { x: (width - across) / 2, y: (height - across * 0.75) / 2, width: across, height: across * 0.75 };
        },
        picture() {
            const { width, height } = this.box, { scale } = this.shot.framing;
            return width * scale / 60 > 1200 ? null : plannerPicture(this.shot.framing, width * scale / 60, height * scale / 60);
        },
        // The dashboard reads the target from the address
        planner() {
            const { key, target, framing: { ra, dec } } = this.shot;
            return '/?' + new URLSearchParams({ tab: 'planner', target: key, name: target, ra, dec });
        },
        night() {
            const { times, target, moon, dark, taken } = this.shot.night;
            if (times.length < 2) return null;
            const at = times.map(t => Date.parse(t)), from = at[0], to = at[at.length - 1];
            const x = (time) => +Math.max(0, Math.min(200, (time - from) / (to - from) * 200)).toFixed(1), y = (altitude) => +(45 - altitude / 2).toFixed(1);
            const line = (heights, use) => {
                let path = '', down = true;
                heights.forEach((a, i) => {
                    const shown = a >= 0 && use(at[i]);
                    if (shown) path += `${down ? 'M' : 'L'}${x(at[i])} ${y(a)}`;
                    down = !shown;
                });
                return path;
            };
            const spans = taken.map(([a, b]) => [Date.parse(a), Date.parse(b)]);
            const during = target.filter((_, i) => spans.some(([a, b]) => at[i] >= a && at[i] <= b));
            return {
                dark: dark.map(([a, b]) => ({ x: x(Date.parse(a)), width: Math.max(0, x(Date.parse(b)) - x(Date.parse(a))) })),
                target: line(target, () => true), moon: line(moon, () => true), limit: y(this.shot.altitude),
                // Each stretch by itself, or a pause would be drawn over
                taken: spans.map(([a, b]) => line(target, t => t >= a - 3e5 && t <= b + 3e5)).join(''),
                highest: during.length ? Math.round(Math.max(...during)) : null,
                first: plannerTime(times[0]), last: plannerTime(times[times.length - 1]),
            };
        },
        nightText() {
            const { night: { date, taken }, nights } = this.shot;
            const hours = taken.length ? `, ${plannerTime(taken[0][0])} to ${plannerTime(taken[taken.length - 1][1])}` : '';
            return `${nights > 1 ? 'Longest night, ' : ''}${plannerDay(date)}${hours}${this.night?.highest ? `, up to ${this.night.highest}°` : ''}`;
        },
        year() {
            const { hours, taken } = this.shot.year, most = Math.max(...hours, 1), step = 200 / hours.length, y = (h) => +(45 - h / most * 43).toFixed(1);
            return {
                area: `M0 45${hours.map((h, i) => `L${(i * step).toFixed(1)} ${y(h)}`).join('')}L200 ${y(hours[0])}V45Z`,
                // A night is thinner than a line, and a short one must still be seen
                taken: taken.map(i => ({ x: +Math.min(199, i * step).toFixed(1), y: Math.min(35, y(hours[i])) })),
            };
        },
        yearText() {
            const { year: { season }, nights } = this.shot;
            const when = !season ? 'Always below your limits' : season.all_year ? 'In season all year' : `In season ${plannerDay(season.first)} to ${plannerDay(season.last)}`;
            return nights > 1 ? `${when}, ${nights} nights` : when;
        },
    },

    methods: {
        async load() {
            this.observer.disconnect();
            try {
                this.shot = (await axios.get(`/api/acquisition/${this.kind}/${encodeURIComponent(this.id)}`, { params: { target: this.target } })).data;
                this.state = this.shot ? 'ready' : 'none';
                if (this.shot) this.$emit('planner', this.planner);
            } catch (error) {
                console.error('Error loading the framing:', error);
                this.state = 'none';
            }
        },
    },

    template: `
        <div class="session-sky" :class="{ none: state === 'none', linked: !linkElsewhere }">
            <h4 class="font-semibold text-gray-800">Framing and season</h4>
            <template v-if="shot">
                <div class="framing" :title="'The frame around ' + shot.target + ' on the sky survey (DSS2, CDS)'">
                    <img v-if="picture && !failed" :src="picture" alt="" @error="failed = true">
                    <svg :viewBox="[box.x, box.y, box.width, box.height].join(' ')" role="img" :aria-label="'Frame around ' + shot.target">
                        <polygon v-for="(corners, i) in shot.framing.frames" :key="i" :points="corners.map(c => c.join(',')).join(' ')"/>
                    </svg>
                </div>
                <div class="charts">
                    <template v-if="shot.night">
                    <figure v-if="night">
                        <figcaption><b v-if="shot.targets > 1">{{ shot.target }}: </b>{{ nightText }}</figcaption>
                        <svg viewBox="0 0 200 46" preserveAspectRatio="none" role="img" aria-label="Altitude from sunset to sunrise. The thick part is when light frames were taken">
                            <rect v-for="(d, i) in night.dark" :key="i" :x="d.x" :width="d.width" y="0" height="45" fill="#1f3a5f" fill-opacity="0.1"/>
                            <line x1="0" x2="200" :y1="night.limit" :y2="night.limit" :stroke="PLANNER.dark" stroke-dasharray="4 3"/>
                            <path :d="night.moon" :stroke="PLANNER.moon"/>
                            <path :d="night.target" :stroke="PLANNER.clear"/>
                            <path :d="night.taken" :stroke="PLANNER.clear" style="stroke-width: 5px"/>
                            <line x1="0" x2="200" y1="45" y2="45" :stroke="PLANNER.dark"/>
                        </svg>
                        <div class="ends"><span>{{ night.first }}</span><span>{{ night.last }}</span></div>
                    </figure>
                    <figure>
                        <figcaption>{{ yearText }}</figcaption>
                        <svg viewBox="0 0 200 46" preserveAspectRatio="none" role="img" aria-label="Hours in each night of the year. The dark lines are the nights with light frames">
                            <path :d="year.area" :fill="PLANNER.pale" stroke="none"/>
                            <rect v-for="(n, i) in year.taken" :key="i" :x="n.x" :y="n.y" width="1" :height="45 - n.y" :fill="PLANNER.clear"/>
                            <line x1="0" x2="200" y1="45" y2="45" :stroke="PLANNER.dark"/>
                        </svg>
                        <div class="ends months" aria-hidden="true"><span v-for="(m, i) in 'JFMAMJJASOND'" :key="i">{{ m }}</span></div>
                    </figure>
                    </template>
                    <p v-if="!linkElsewhere" class="planner-links text-sm text-right"><a :href="planner" :target="SessionPages.mainTab">Open in Planner</a></p>
                </div>
            </template>
        </div>
    `,
};
