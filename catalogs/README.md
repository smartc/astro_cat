# Deep sky catalog

`deep_sky.csv` lists the objects that AstroCat labels on solved frames. It is made from:

| Source | Used for | Terms |
|---|---|---|
| [OpenNGC](https://github.com/mattiaverga/OpenNGC) by Mattia Verga | Messier, NGC and IC objects, and common names | [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) |
| Sharpless (1959), VizieR VII/20 | Sh2 nebulae | Cite the catalog |
| Barnard (1927), VizieR VII/220A | Barnard dark nebulae | Cite the catalog |
| Lynds (1962), VizieR VII/7A | LDN dark nebulae | Cite the catalog |
| Lynds (1965), VizieR VII/9 | Brightness of nebulae | Cite the catalog |
| IAU Catalog of Star Names | Named stars down to magnitude 6.5 | |

The names were rewritten (`NGC0224` became `NGC 224`), and stars and duplicates in OpenNGC were left out.
Sh2-244 was merged into M 1, which it is, and the names W 3, W 4 and W 5 were added. LDN gives an area, so those objects are drawn as circles of the same area. Because it contains OpenNGC
data, `deep_sky.csv` is itself under CC BY-SA 4.0.

This research has made use of the VizieR catalogue access tool, CDS, Strasbourg, France.

Positions and sizes: `ra` and `dec` are J2000 degrees, `major` and `minor` are arcminutes, and `angle` runs
from north to east in degrees.

`level` says how easy a nebula is to see: 1 is easy, 2 is in between and 3 is faint. It is from the brightness that Lynds (1965)
or else Sharpless gave, and for dark nebulae from the opacity in LDN. It is empty where neither catalog has the object.
