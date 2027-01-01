// The Projects page is optional. This is the event that tells when it's turned on or off, and where the browser keeps it
const PROJECTS_ON = 'fitscat_projects_on';
// As it was the last time, until the server answers. Without the Projects page, the wish lists are in the Planner
const ProjectsSwitch = Vue.reactive({ on: localStorage.getItem('fitscat_projects_on') === 'true' });

/**
 * App Header Component - Shared across all pages
 * Uses the StarfieldBackground component for visual effect
 */

const AppHeader = {
    template: `
        <header class="relative text-white p-4 shadow-lg" style="flex-shrink: 0; height: 128px; z-index: 50;">
            <!-- Starfield Background Component -->
            <starfield-background></starfield-background>
            
            <!-- Content layer (logo, menu, etc.) -->
            <div class="relative z-10 flex justify-between items-center px-4 h-full">
                <div class="flex flex-shrink-0 items-center cursor-pointer" @click="goToDashboard">
                    <h1 class="text-lg font-bold flex-shrink-0"><img src="/static/assets/logo.png" alt="AstroCat" style="width: 96px; max-width: none; height: 96px;"></h1>
                </div>
                
                <nav class="header-nav" aria-label="Main pages">
                    <a v-for="[tab, label] in mainPages" :key="tab" :href="'/?tab=' + tab" :aria-current="$root.activeTab === tab ? 'page' : null"
                       @click.exact.prevent="openTab(tab)">{{ label }}</a>
                </nav>

                <div ref="menus" class="flex items-center space-x-2">
                    <div class="relative">
                        <button @click="toggle('menuOpen')" aria-label="Menu" title="Menu" :aria-expanded="menuOpen"
                                class="p-2 rounded hover:bg-gray-700 transition focus:outline-none focus:ring-2 focus:ring-gray-500">
                            <span v-html="icons.bars3"></span>
                        </button>
                
                        <div v-show="menuOpen" 
                             class="absolute right-0 mt-2 w-56 bg-white rounded-lg shadow-xl z-50 py-2">
                        
                            <!-- Navigation Items -->
                            <a @click="openTab('dashboard')" class="menu-item">
                                <span v-html="icons.home"></span>
                                Overview
                            </a>

                            <a @click="openTab('sky-map')" class="menu-item">
                                <span v-html="icons.star"></span>
                                Sky Map
                            </a>

                            <a @click="openTab('targets')" class="menu-item">
                                <span v-html="icons.target"></span>
                                Targets
                            </a>

                            <a @click="openTab('planner')" class="menu-item">
                                <span v-html="icons.clock"></span>
                                Planner
                            </a>

                            <a v-if="projects" @click="openTab('projects')" class="menu-item">
                                <span v-html="icons.clipboard"></span>
                                Projects
                            </a>
                        
                            <a @click="navigateTo('/?tab=files')" class="menu-item">
                                <span v-html="icons.files"></span>
                                Files
                            </a>
                        
                            <a @click="openTab('imaging-sessions')" class="menu-item">
                                <span v-html="icons.calendar"></span>
                                Imaging Sessions
                            </a>
                        
                            <a @click="openTab('processing-sessions')" class="menu-item">
                                <span v-html="icons.clipboard"></span>
                                Processing Sets
                            </a>
                        
                            <a @click="navigateTo('/?tab=operations')" class="menu-item">
                                <span v-html="icons.cog"></span>
                                Operations
                            </a>
                        
                            <div class="border-t border-gray-200 my-2"></div>
                        
                            <!-- Additional Items -->
                            <a @click="navigateTo('/?tab=equipment')" class="menu-item">
                                <span v-html="icons.monitor"></span>
                                Equipment
                            </a>
                        
                            <a @click="navigateTo('/database-viewer')" class="menu-item">
                                <span v-html="icons.database"></span>
                                Database Browser
                            </a>

                            <a @click="navigateTo('/s3-backup-viewer')" class="menu-item">
                                <span v-html="icons.upload"></span>
                                S3 Backup
                            </a>
                        
                            <a @click="navigateTo('/?tab=configuration')" class="menu-item">
                                <span v-html="icons.settings"></span>
                                Configuration
                            </a>
                        </div>
                    </div>

                    <div class="relative">
                        <button @click="toggle('userOpen')" aria-label="Account" title="Account" :aria-expanded="userOpen"
                                class="p-2 rounded hover:bg-gray-700 transition focus:outline-none focus:ring-2 focus:ring-gray-500">
                            <span v-html="icons.user"></span>
                        </button>

                        <div v-show="userOpen" class="absolute right-0 mt-2 w-56 bg-white rounded-lg shadow-xl z-50 py-2">
                            <p v-if="username" class="px-4 py-2 text-sm text-gray-500 break-words">Logged in as <strong class="text-gray-800">{{ username }}</strong></p>
                            <div v-if="username" class="border-t border-gray-200 my-2"></div>
                            <a @click="navigateTo('/?tab=account')" class="menu-item">
                                <span v-html="icons.user"></span>
                                Account
                            </a>
                            <a @click="logOut" class="menu-item">
                                <span v-html="icons.logout"></span>
                                Log out
                            </a>
                        </div>
                    </div>
                </div>
            </div>
        </header>
    `,
    
    components: {
        'starfield-background': StarfieldBackground
    },
    
    data() {
        return {
            menuOpen: false,
            userOpen: false,
            username: '',
            allPages: [['dashboard', 'Overview'], ['sky-map', 'Sky Map'], ['targets', 'Targets'], ['planner', 'Planner'], ['projects', 'Projects'],
                        ['imaging-sessions', 'Imaging Sessions'], ['processing-sessions', 'Processing Sets']]
        }
    },
    
    computed: {
        projects: () => ProjectsSwitch.on,
        mainPages() { return this.allPages.filter(([tab]) => tab !== 'projects' || this.projects); },
        icons() {
            return window.Icons;
        },
        databaseUrl() {
            // Use proxy path for database browser
            return '/db-browser';
        }
    },

    async mounted() {
        document.addEventListener('click', this.closeFromOutside);
        // Clicks inside a page's frame only show up here as losing focus
        window.addEventListener('blur', this.closeMenus);
        document.addEventListener('keydown', this.closeOnEscape);
        window.addEventListener(PROJECTS_ON, this.showProjects);
        ApiService.projects.getStatus().then(({ data }) => this.showProjects({ detail: data.on }), () => {});
        const response = await fetch('/api/auth/status');
        if (response.ok) this.username = (await response.json()).username;
    },

    beforeUnmount() {
        document.removeEventListener('click', this.closeFromOutside);
        window.removeEventListener('blur', this.closeMenus);
        document.removeEventListener('keydown', this.closeOnEscape);
        window.removeEventListener(PROJECTS_ON, this.showProjects);
    },

    methods: {
        showProjects({ detail: on }) {
            ProjectsSwitch.on = on;
            localStorage.setItem(PROJECTS_ON, on);
        },

        toggle(menu) {
            const open = !this[menu];
            this.closeMenus();
            this[menu] = open;
        },

        closeMenus() {
            this.menuOpen = false;
            this.userOpen = false;
        },

        closeFromOutside(event) {
            if (!this.$refs.menus.contains(event.target)) this.closeMenus();
        },

        closeOnEscape(event) {
            if (event.key === 'Escape') this.closeMenus();
        },

        logOut() {
            window.logOut();
        },

        goToDashboard() {
            this.navigateTo('/');
        },
        
        // Without loading the page again, when already on it
        openTab(tab) {
            if (this.$root.changeTab) this.$root.changeTab(tab);
            else this.navigateTo(`/?tab=${tab}`);
            this.closeMenus();
        },

        navigateTo(path) {
            // The pages of sessions and sets have tabs of their own, and stay open
            if (window.SessionPages) SessionPages.openMain(path);
            else window.location.href = path;
            this.closeMenus();
        },
        
        openDatabaseDirectly() {
            window.open(this.databaseUrl, '_blank', 'width=1400,height=900');
            this.menuOpen = false;
        }
    }
};

window.AppHeader = AppHeader;