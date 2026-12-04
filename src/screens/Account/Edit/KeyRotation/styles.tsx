import StyleService from '@services/StyleService';
import { AppSizes, AppFonts } from '@theme';

/* Styles ==================================================================== */
const styles = StyleService.create({
    container: {
        flex: 1,
        flexDirection: 'column',
        backgroundColor: '$background',
    },
    content: {
        padding: AppSizes.paddingSml,
    },
    text: {
        fontFamily: AppFonts.base.family,
        fontSize: AppFonts.base.size,
        color: '$textPrimary',
        marginBottom: AppSizes.paddingSml,
    },
    message: {
        marginBottom: AppSizes.paddingSml,
    },
    input: {
        marginBottom: AppSizes.paddingSml,
    },
});

export default styles;
