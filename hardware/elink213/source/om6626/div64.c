#ifdef EL_ORIGINAL_PRODUCT
#include <stdint.h>
/* ARM EABI's signed/unsigned division wrappers both use this libgcc helper.
 * Binary long division trades a few dozen iterations for space in the APP slot. */
__attribute__((externally_visible,used))
uint64_t __udivmoddi4(uint64_t value,uint64_t divisor,uint64_t *remainder)
{
    uint64_t quotient=0,bit=1;
    if(divisor){
        while(divisor <= (value>>1)){divisor<<=1;bit<<=1;}
        do {
            if(value>=divisor){value-=divisor;quotient|=bit;}
            divisor>>=1;
            bit>>=1;
        }while(bit);
    }
    if(remainder)*remainder=value;
    return quotient;
}
#endif
