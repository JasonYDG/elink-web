/* Shared date overlay for direct uploads and frames loaded by the image album module. */
__attribute__((section(".clock.rodata"))) static const char photo_year_month[]="%u/%02u";
__attribute__((section(".clock.rodata"))) static const char photo_weekdays[]="日一二三四五六";
__attribute__((noinline)) static void photo_label(int y,const char *s){
    /* Four lunar characters fit at 18px. Leap months need a fifth character. */
    u32 face=(y==81 && !(G[5]&128))?MAIN:SMALL;
    font(face);text(212-width(face,s)/2,y,s,0);
}
__attribute__((section(".photo.day"),noinline)) static void photo_day(unsigned day){
    if(day<1 || day>31)return;
    u32 atlas=date_bank();
    if(atlas){
        const u8 *pair=(const u8 *)PHOTO_DAYS+(day-1)*6;
        date_glyph(atlas,pair);date_glyph(atlas,pair+3);
    }
}
__attribute__((section(".reminder.main"),noinline)) static void photo_calendar(void){
    char t[40];
    for(unsigned i=0;i<(250-174)*16;i++){BW[i]=255;RR[i]=0;}
    FORMAT(t,photo_year_month,G[2],E[7]+1);photo_label(2,t);
    photo_day(E[8]+1);
    font(MAIN);text(185,60,"星期",0);
    unsigned w=G[3]*3;for(unsigned i=0;i<3;i++)t[i]=photo_weekdays[w+i];t[3]=0;text(221,60,t,0);
    band(174,58,76,20,0);
    lunar(t);photo_label(81,t);
    next_term(t);int x=212-(36+width(SMALL,t+6))/2;char ch=t[6];t[6]=0;
    product_ink(MAIN,x,101,t,1);t[6]=ch;font(SMALL);text(x+36,106,t+6,0);
}
