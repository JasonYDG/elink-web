#ifndef ELINK213_YELLOW_PAPER_H
#define ELINK213_YELLOW_PAPER_H
#include "product_platform.h"

/* Called after the foreground is drawn. In the ZKC21B frame, white has
   BW=1 and pigment=0. Setting pigment only on those pixels keeps black
   type and red ink intact, including on previously stored images. */
static void yellow_paper(unsigned x, unsigned y, unsigned width, unsigned height)
{
    for (unsigned col = x; col < x + width; ++col) {
        unsigned base = (EL_WIDTH - 1 - col) * EL_STRIDE;
        for (unsigned row = y; row < y + height; ++row) {
            unsigned offset = base + row / 8;
            unsigned mask = 0x80u >> (row % 8);
            RR[offset] |= BW[offset] & mask;
        }
    }
}
#endif
